use super::*;
use std::{
    env,
    ffi::OsStr,
    mem::size_of,
    ops::{Deref, DerefMut},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::{ChildExt, CommandExt},
    },
    path::PathBuf,
    process::Child,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
    System::{JobObjects::*, Threading::*},
};

/// A Windows child may inherit *all* inheritable handles alongside the new
/// stdio handles Rust sets up. Keep redirected parent pipes out of grandchildren:
/// otherwise an already-exited "ensure" keeps the client's output() waiting.
pub fn isolate_stdio() -> io::Result<()> {
    for handle in [
        io::stdin().as_raw_handle(),
        io::stdout().as_raw_handle(),
        io::stderr().as_raw_handle(),
    ] {
        // SAFETY: these handles are borrowed from this process. Only pipe
        // inheritance changes, and this runs before starting any threads.
        unsafe {
            if GetFileType(handle) == FILE_TYPE_PIPE
                && SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
    }
    Ok(())
}

pub fn background(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW);
}

pub struct ManagedChild {
    child: Child,
    // Closing the last handle also kills grandchildren on adapter or daemon failure.
    job: OwnedHandle,
}
impl ManagedChild {
    pub fn wait_with_output(self) -> io::Result<std::process::Output> {
        // Keep the job alive until both of the child's output streams are drained.
        self.child.wait_with_output()
    }
}

impl Deref for ManagedChild {
    type Target = Child;
    fn deref(&self) -> &Child {
        &self.child
    }
}
impl DerefMut for ManagedChild {
    fn deref_mut(&mut self) -> &mut Child {
        &mut self.child
    }
}

pub fn spawn(cmd: &mut Command) -> io::Result<ManagedChild> {
    // SAFETY: all handles are owned and remain live until the API call returns.
    unsafe {
        let handle = CreateJobObjectW(null(), null());
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        // No package shim or agent can spawn an unmanaged descendant before assignment.
        let mut child = cmd
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .spawn()?;
        if AssignProcessToJobObject(handle, child.as_raw_handle()) == 0
            || ResumeThread(child.main_thread_handle().as_raw_handle()) == u32::MAX
        {
            let err = io::Error::last_os_error();
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
        Ok(ManagedChild { child, job })
    }
}

pub fn terminate(child: &mut ManagedChild) {
    // A job handle, unlike a PID, cannot be reused by an unrelated process.
    unsafe {
        if TerminateJobObject(child.job.as_raw_handle(), 1) == 0 {
            let _ = child.kill();
        }
    }
    let _ = child.wait();
}

pub fn executable(name: &str) -> Option<PathBuf> {
    resolve(name, &env::current_dir().ok()?)
}

pub fn resolve(name: impl AsRef<Path>, cwd: &Path) -> Option<PathBuf> {
    let name = name.as_ref();
    if name.as_os_str().is_empty() {
        return None;
    }
    fn candidate(path: PathBuf) -> Option<PathBuf> {
        const EXTENSIONS: [&str; 3] = ["exe", "cmd", "bat"];
        if path
            .extension()
            .is_some_and(|ext| EXTENSIONS.iter().any(|e| ext.eq_ignore_ascii_case(e)))
        {
            return path.is_file().then_some(path);
        }
        // Append instead of replacing the suffix of names like "foo.cli".
        EXTENSIONS
            .iter()
            .map(|ext| {
                let mut file = path.clone().into_os_string();
                file.push(".");
                file.push(ext);
                PathBuf::from(file)
            })
            .find(|file| file.is_file())
    }
    if name.components().count() != 1 || name.has_root() {
        return candidate(cwd.join(name));
    }
    let path = env::var_os("PATH").unwrap_or_default();
    let npm = env::var_os("APPDATA").map(|p| PathBuf::from(p).join("npm"));
    let local = env::home_dir().map(|p| p.join(".local/bin"));
    // Empty PATH entries must never execute programs from an agent's workspace.
    env::split_paths(&path)
        .chain(npm)
        .chain(local)
        .filter(|p| p.is_absolute())
        .find_map(|p| candidate(p.join(name)))
}

pub fn wide(value: &OsStr) -> io::Result<Vec<u16>> {
    let mut result: Vec<_> = value.encode_wide().collect();
    if result.contains(&0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    result.push(0);
    Ok(result)
}

// Construct the DACL from TokenUser. The default owner of an elevated process
// may be a group, so an owner-only security descriptor is not sufficient here.
pub struct UserAcl(*mut ACL);
impl Drop for UserAcl {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0.cast());
        }
    }
}
impl UserAcl {
    pub fn new(inherit: bool) -> io::Result<Self> {
        // SAFETY: GetTokenInformation writes a TOKEN_USER followed by its SID
        // into aligned storage. SetEntriesInAcl copies the SID before it is freed.
        unsafe {
            let mut raw = null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) == 0 {
                return Err(io::Error::last_os_error());
            }
            let token = OwnedHandle::from_raw_handle(raw);
            let mut size = 0;
            GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut size);
            if size < size_of::<TOKEN_USER>() as u32 {
                return Err(io::Error::last_os_error());
            }
            let mut buffer = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
            let user = buffer.as_mut_ptr().cast::<TOKEN_USER>();
            if GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                user.cast(),
                size,
                &mut size,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            let entry = EXPLICIT_ACCESS_W {
                grfAccessPermissions: FILE_ALL_ACCESS,
                grfAccessMode: SET_ACCESS,
                grfInheritance: if inherit {
                    SUB_CONTAINERS_AND_OBJECTS_INHERIT
                } else {
                    0
                },
                Trustee: TRUSTEE_W {
                    TrusteeForm: TRUSTEE_IS_SID,
                    TrusteeType: TRUSTEE_IS_USER,
                    ptstrName: (*user).User.Sid.cast(),
                    ..Default::default()
                },
            };
            let mut acl = null_mut();
            let status = SetEntriesInAclW(1, &entry, null(), &mut acl);
            if status != 0 {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
            Ok(Self(acl))
        }
    }

    // A workspace we already initialized has one inheritable access-allowed
    // entry for the user, protected against permissions from the parent.
    fn matches_directory(&self, dir: &fs::File) -> io::Result<bool> {
        let mut acl = null_mut();
        let mut descriptor = null_mut();
        // SAFETY: GetSecurityInfo returns the DACL inside the returned descriptor.
        // Read only verified, single-entry ACLs before freeing that descriptor.
        unsafe {
            let status = GetSecurityInfo(
                dir.as_raw_handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut acl,
                null_mut(),
                &mut descriptor,
            );
            if status != 0 {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
            let (mut control, mut revision) = (0, 0);
            let (mut actual, mut expected) = (null_mut(), null_mut());
            let matches = !acl.is_null()
                && GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) != 0
                && control & SE_DACL_PROTECTED != 0
                && (*acl).AceCount == 1
                && GetAce(acl, 0, &mut actual) != 0
                && GetAce(self.0, 0, &mut expected) != 0
                && {
                    let bytes = |ace: *mut std::ffi::c_void| {
                        let len = (*ace.cast::<ACE_HEADER>()).AceSize as usize;
                        std::slice::from_raw_parts(ace.cast::<u8>(), len)
                    };
                    bytes(actual) == bytes(expected)
                };
            LocalFree(descriptor);
            Ok(matches)
        }
    }

    pub fn descriptor(&self) -> io::Result<SECURITY_DESCRIPTOR> {
        let mut desc = SECURITY_DESCRIPTOR::default();
        unsafe {
            let ptr = (&raw mut desc).cast();
            if InitializeSecurityDescriptor(ptr, 1) == 0
                || SetSecurityDescriptorDacl(ptr, 1, self.0, 0) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(desc)
    }
}

pub fn private_dir(path: &Path) -> io::Result<()> {
    secure_directory(path, false)
}

pub fn workspace_dir(path: &Path) -> io::Result<()> {
    secure_directory(path, true)
}

fn secure_directory(path: &Path, workspace: bool) -> io::Result<()> {
    fs::create_dir_all(path)?;
    let dir = fs::OpenOptions::new()
        .access_mode(WRITE_DAC | READ_CONTROL | FILE_GENERIC_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| io::Error::other(format!("打开私有目录失败: {e}")))?;
    let meta = dir.metadata()?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::other("私有目录不能是重解析点"));
    }
    let acl = UserAcl::new(true)?;
    // SetSecurityInfo propagates inheritable ACEs to existing descendants.
    // A typo in --workspace or JELLI_HOME must never rewrite a project tree.
    // Check after listing, since another concurrent launch can initialize the
    // empty directory and create startup.lock while we open the handle.
    if workspace && fs::read_dir(path)?.next().transpose()?.is_some() {
        if acl.matches_directory(&dir)? {
            return Ok(());
        }
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "JELLI_HOME / --workspace 必须是空目录或当前用户的 Jelli 私有数据目录。未修改现有权限。",
        ));
    }
    // Use the checked handle, not a second lookup of the path.
    let status = unsafe {
        SetSecurityInfo(
            dir.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            acl.0,
            null(),
        )
    };
    if status != 0 {
        return Err(io::Error::other(format!(
            "设置私有目录权限失败: {}",
            io::Error::from_raw_os_error(status as i32)
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{process::Stdio, thread, time::Duration};
    #[test]
    fn discovery_handles_cmd_exe_spaces_and_unicode() {
        let tmp = tempfile::tempdir().unwrap();
        let name = tmp.path().join("模拟 Agent.cli");
        let shim = tmp.path().join("模拟 Agent.cli.cmd");
        fs::write(&shim, "@echo off\r\necho adapter-ok\r\n").unwrap();
        assert_eq!(resolve(&name, tmp.path()), Some(shim.clone()));
        let mut command = super::super::command(&shim).unwrap();
        command.stdout(Stdio::piped());
        let mut child = spawn(&mut command).unwrap();
        let output = std::io::read_to_string(child.stdout.take().unwrap()).unwrap();
        assert!(child.wait().unwrap().success());
        assert_eq!(output.trim(), "adapter-ok");
        let exe = tmp.path().join("模拟 Agent.cli.exe");
        fs::write(&exe, []).unwrap();
        assert_eq!(resolve(name, tmp.path()), Some(exe));
        assert!(resolve("unavailable-test-jelli.txt", tmp.path()).is_none());
    }

    #[test]
    fn closing_a_job_stops_its_descendants() {
        let mut cmd = Command::new(env::var_os("ComSpec").unwrap());
        cmd.args(["/d", "/c", "ping.exe -n 60 127.0.0.1"])
            .stdout(Stdio::null());
        let mut child = spawn(&mut cmd).unwrap();
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        for _ in 0..100 {
            assert_ne!(
                unsafe {
                    QueryInformationJobObject(
                        child.job.as_raw_handle(),
                        JobObjectBasicAccountingInformation,
                        (&raw mut info).cast(),
                        size_of_val(&info) as u32,
                        null_mut(),
                    )
                },
                0
            );
            if info.ActiveProcesses >= 2 {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(info.ActiveProcesses >= 2);
        terminate(&mut child);
        for _ in 0..100 {
            assert_ne!(
                unsafe {
                    QueryInformationJobObject(
                        child.job.as_raw_handle(),
                        JobObjectBasicAccountingInformation,
                        (&raw mut info).cast(),
                        size_of_val(&info) as u32,
                        null_mut(),
                    )
                },
                0
            );
            if info.ActiveProcesses == 0 {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("job retained a running descendant")
    }

    #[test]
    fn endpoint_inherits_only_the_users_acl() {
        let tmp = tempfile::tempdir().unwrap();
        private_dir(tmp.path()).unwrap();
        let endpoint = tmp.path().join("endpoint.json");
        fs::write(&endpoint, "test").unwrap();
        let file = fs::File::open(endpoint).unwrap();
        let mut acl = null_mut();
        let mut descriptor = null_mut();
        unsafe {
            assert_eq!(
                GetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    null_mut(),
                    null_mut(),
                    &mut acl,
                    null_mut(),
                    &mut descriptor
                ),
                0
            );
            assert!(!acl.is_null());
            assert_eq!((*acl).AceCount, 1);
            let expected = UserAcl::new(false).unwrap();
            let mut inherited = null_mut();
            let mut current = null_mut();
            assert_ne!(GetAce(acl, 0, &mut inherited), 0);
            assert_ne!(GetAce(expected.0, 0, &mut current), 0);
            let entry = inherited.cast::<ACCESS_ALLOWED_ACE>();
            assert_eq!((*entry).Header.AceType, 0);
            assert_ne!(
                EqualSid(
                    (&raw mut (*entry).SidStart).cast(),
                    (&raw mut (*current.cast::<ACCESS_ALLOWED_ACE>()).SidStart).cast()
                ),
                0
            );
            LocalFree(descriptor);
        }
    }
}
