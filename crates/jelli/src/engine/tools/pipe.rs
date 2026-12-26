//! One request per connection, matching the Unix bridge. Never publish daemon credentials.
use super::*;
use crate::platform::windows::{UserAcl, wide};
use std::os::windows::{
    fs::OpenOptionsExt,
    io::{AsRawHandle, FromRawHandle},
};
use windows_sys::Win32::{
    Foundation::*, Security::SECURITY_ATTRIBUTES, Storage::FileSystem::*, System::Pipes::*,
};

pub struct Bridge {
    root: PathBuf,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
}
impl Drop for Bridge {
    fn drop(&mut self) {
        self.stop.store(true, std::sync::atomic::Ordering::Release);
        // Wake a pending ConnectNamedPipe. No credentials or tool request are sent.
        let _ = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(self.root.join(socket_name()));
    }
}
impl Bridge {
    pub fn path(&self) -> &Path {
        &self.root
    }
}

fn listen(address: &Path, first: bool) -> io::Result<Stream> {
    let name = wide(address.as_os_str())?;
    let acl = UserAcl::new(false)?;
    let mut descriptor = acl.descriptor()?;
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: (&raw mut descriptor).cast(),
        bInheritHandle: 0,
    };
    let flags = if first {
        FILE_FLAG_FIRST_PIPE_INSTANCE
    } else {
        0
    };
    // The descriptor and its ACL live through creation. The returned file owns the handle.
    unsafe {
        let raw = CreateNamedPipeW(
            name.as_ptr(),
            PIPE_ACCESS_DUPLEX | flags,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            65536,
            65536,
            5000,
            &attributes,
        );
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Stream::from_raw_handle(raw))
    }
}

pub fn bridge() -> Result<Bridge> {
    let root = PathBuf::from(format!(r"\\.\pipe\jelli-{}", id()));
    let address = root.join(socket_name());
    let mut listener = listen(&address, true)?;
    // One adapter serves a single turn. Keep an instance open between accepts
    // so a second server cannot claim the name.
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stopping = stop.clone();
    thread::spawn(move || {
        while !stopping.load(std::sync::atomic::Ordering::Acquire) {
            if unsafe { ConnectNamedPipe(listener.as_raw_handle(), std::ptr::null_mut()) } == 0
                && io::Error::last_os_error().raw_os_error() != Some(ERROR_PIPE_CONNECTED as i32)
            {
                break;
            }
            if stopping.load(std::sync::atomic::Ordering::Acquire) {
                break;
            }
            let Ok(next) = listen(&address, false) else {
                break;
            };
            let socket = std::mem::replace(&mut listener, next);
            thread::spawn(move || {
                let _ = handle(socket);
            });
        }
    });
    Ok(Bridge { root, stop })
}

pub(super) fn request(address: &Path, params: &Value) -> Result<Value> {
    let name = wide(address.as_os_str())?;
    let mut socket = loop {
        match fs::OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(address)
        {
            Ok(file) => break file,
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                if unsafe { WaitNamedPipeW(name.as_ptr(), 5000) } == 0 {
                    return Err(io::Error::last_os_error().into());
                }
            }
            Err(e) => return Err(e.into()),
        }
    };
    writeln!(socket, "{params}")?;
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut line = String::new();
        let _ = tx.send(BufReader::new(socket).read_line(&mut line).map(|_| line));
    });
    Ok(serde_json::from_str(
        &rx.recv_timeout(Duration::from_secs(310))??,
    )?)
}

#[test]
fn local_bridge_rejects_unknown_tools_and_releases_its_name() {
    let bridge = bridge().unwrap();
    let path = bridge.path().join(socket_name());
    assert!(listen(&path, true).is_err());
    for _ in 0..3 {
        let result = request(&path, &json!({"name":"not_a_tool"})).unwrap();
        assert_eq!(result["error"], "未知的 Jelli 工具");
    }
    drop(bridge);
    for _ in 0..100 {
        if listen(&path, true).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("pipe listener still owns the name");
}
