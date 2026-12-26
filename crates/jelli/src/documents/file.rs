use super::*;
#[cfg(unix)]
use std::ffi::CString;
#[cfg(unix)]
use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};

pub(super) struct Snapshot {
    pub content: Option<String>,
    pub version: String,
    stamp: String,
}

#[cfg(unix)]
fn stamp(_: &File, m: &fs::Metadata) -> std::io::Result<String> {
    Ok(format!(
        "{}-{}-{}-{}-{}",
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime(),
        m.mtime_nsec()
    ))
}

#[cfg(unix)]
fn change(m: &fs::Metadata) -> String {
    format!("{}-{}", m.ctime(), m.ctime_nsec())
}

#[cfg(windows)]
fn stamp(file: &File, _: &fs::Metadata) -> std::io::Result<String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::*;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let time = info.ftLastWriteTime;
    Ok(format!(
        "{}-{}-{}-{}-{}-{}-{}",
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        info.nFileSizeHigh,
        info.nFileSizeLow,
        time.dwHighDateTime,
        time.dwLowDateTime
    ))
}

#[cfg(windows)]
fn change(m: &fs::Metadata) -> String {
    use std::os::windows::fs::MetadataExt;
    format!("{}-{}", m.creation_time(), m.last_write_time())
}

pub(super) fn read(path: &Path) -> Result<Snapshot, String> {
    let read = || -> std::io::Result<Snapshot> {
        let mut options = OpenOptions::new();
        #[cfg(unix)]
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        #[cfg(windows)]
        std::os::windows::fs::OpenOptionsExt::custom_flags(
            &mut options,
            windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
        );
        let mut file = options.read(true).open(path)?;
        let before = file.metadata()?;
        if !before.is_file() {
            return Err(std::io::Error::other("预期普通文档文件"));
        }
        #[cfg(windows)]
        if std::os::windows::fs::MetadataExt::file_attributes(&before) & 0x400 != 0 {
            return Err(std::io::Error::other("文档不能是重解析点"));
        }
        let stamp_before = stamp(&file, &before)?;
        let mut bytes = Vec::new();
        (&mut file)
            .take((DOCUMENT_LIMIT + 1) as u64)
            .read_to_end(&mut bytes)?;
        let after = file.metadata()?;
        if stamp_before != stamp(&file, &after)? || change(&before) != change(&after) {
            return Err(std::io::Error::other("文档正在被修改，请重新读取"));
        }
        let content = if bytes.len() > DOCUMENT_LIMIT {
            None
        } else {
            Some(
                String::from_utf8(bytes)
                    .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?,
            )
        };
        Ok(Snapshot {
            content,
            version: format!("{stamp_before}-{}", change(&after)),
            stamp: stamp_before,
        })
    };
    read().map_err(|e| format!("读取 {} 失败：{e}", path.display()))
}

pub(super) fn write_new(path: &Path, content: &str) -> std::io::Result<()> {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    let mut f = options.write(true).create_new(true).open(path)?;
    f.write_all(content.as_bytes())?;
    f.sync_all()
}

#[cfg(windows)]
pub(super) fn sync_parent(_: &Path) -> std::io::Result<()> {
    // Windows does not support syncing directory handles. write_new flushes the file.
    Ok(())
}

#[cfg(unix)]
pub(super) fn sync_parent(path: &Path) -> std::io::Result<()> {
    File::open(path.parent().unwrap())?.sync_all()
}

#[cfg(windows)]
fn exchange(a: &Path, b: &Path) -> std::io::Result<()> {
    use crate::platform::windows::wide;
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
    let backup = a.with_file_name(format!(".conflict-{}.md", id()));
    let (target, replacement, previous) = (
        wide(a.as_os_str())?,
        wide(b.as_os_str())?,
        wide(backup.as_os_str())?,
    );
    // ReplaceFile publishes the new content and retains the displaced file, including
    // an external editor's open handles. Never delete the backup on a partial failure.
    if unsafe {
        ReplaceFileW(
            target.as_ptr(),
            replacement.as_ptr(),
            previous.as_ptr(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    } == 0
    {
        let error = std::io::Error::last_os_error();
        if backup.exists() {
            return Err(std::io::Error::other(format!(
                "{error}，请检查备份 {}",
                backup.display()
            )));
        }
        return Err(error);
    }
    jelli::replace_file(&backup, b).map_err(|e| {
        std::io::Error::other(format!("文档已替换，上一版本在 {}：{e}", backup.display()))
    })
}

#[cfg(unix)]
fn exchange(a: &Path, b: &Path) -> std::io::Result<()> {
    let a = CString::new(a.as_os_str().as_bytes())?;
    let b = CString::new(b.as_os_str().as_bytes())?;
    // Both names exist throughout the swap. The displaced inode remains available for verification.
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_SWAP,
        )
    };
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    };
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "文件系统不支持原子交换",
    ))
}

fn retire_previous(path: &Path, prefix: &str) -> Result<(), String> {
    for entry in fs::read_dir(path.parent().unwrap()).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(expected) = name.to_str().and_then(|name| name.strip_prefix(prefix)) else {
            continue;
        };
        let old = entry.path();
        if read(&old).is_ok_and(|snapshot| snapshot.stamp == expected) {
            fs::remove_file(old).map_err(|e| e.to_string())?;
        } else {
            let recovery = path.with_file_name(format!(
                ".{}.conflict-{}.md",
                path.file_name().unwrap().to_string_lossy(),
                id()
            ));
            fs::rename(&old, &recovery)
                .map_err(|e| format!("保留编辑器版本 {} 失败：{e}", old.display()))?;
            return Err(format!(
                "发现延迟的外部编辑，已保存在 {}。请核对后重试。",
                recovery.display()
            ));
        }
    }
    Ok(())
}

pub(super) fn replace(path: &Path, before: &Snapshot, content: &str) -> Result<(), String> {
    replace_with(path, before, content, exchange)
}

fn replace_with(
    path: &Path,
    before: &Snapshot,
    content: &str,
    mut exchange: impl FnMut(&Path, &Path) -> std::io::Result<()>,
) -> Result<(), String> {
    let name = path.file_name().unwrap().to_string_lossy();
    let prefix = format!(".{name}.previous-");
    retire_previous(path, &prefix)?;
    // A crash before verification leaves both versions in the private Agent directory.
    let recovery = path.with_file_name(format!(".{name}.conflict-{}.md", id()));
    write_new(&recovery, content).map_err(|e| e.to_string())?;
    if let Err(e) = exchange(path, &recovery) {
        #[cfg(unix)]
        {
            let _ = fs::remove_file(&recovery);
            return Err(format!("无法原子交换 {}，原文档未替换：{e}", path.display()));
        }
        #[cfg(windows)]
        return Err(format!(
            "无法原子交换 {}，请检查原文档和 {}：{e}",
            path.display(),
            recovery.display()
        ));
    }
    sync_parent(path).map_err(|e| {
        format!(
            "文档已交换，核对 {} 和 {}：{e}",
            path.display(),
            recovery.display()
        )
    })?;
    let displaced = read(&recovery).map_err(|e| {
        format!(
            "文档已交换，两个版本保存在 {} 和 {}：{e}",
            path.display(),
            recovery.display()
        )
    })?;
    if displaced.stamp != before.stamp || displaced.content != before.content {
        // Another editor might already have changed the *new* active file. Swapping back
        // retains that actual file as the conflict copy as well.
        exchange(path, &recovery).map_err(|e| {
            format!(
                "恢复外部编辑失败，两个版本保存在 {} 和 {}：{e}",
                path.display(),
                recovery.display()
            )
        })?;
        sync_parent(path).map_err(|e| {
            format!(
                "恢复已交换但未确认写入磁盘，请检查 {} 和 {}：{e}",
                path.display(),
                recovery.display()
            )
        })?;
        return Err(format!(
            "外部编辑与写入冲突，已恢复外部版本；另一版本保存在 {}。请重新读取。",
            recovery.display()
        ));
    }
    let previous = path.with_file_name(format!("{prefix}{}", displaced.stamp));
    jelli::replace_file(&recovery, &previous)
        .map_err(|e| format!("已写入，上一版本保存在 {}：{e}", recovery.display()))?;
    sync_parent(path).map_err(|e| format!("已写入，磁盘同步失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, SeekFrom};

    #[test]
    fn races_keep_the_editor_save_and_the_proposed_update() {
        let dir = std::env::temp_dir().join(id());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("MEMORY.md");
        write_new(&path, "original").unwrap();
        let before = read(&path).unwrap();
        let saved = dir.join("editor-save");
        write_new(&saved, "external").unwrap();
        fs::rename(saved, &path).unwrap();
        let error = replace(&path, &before, "proposed").unwrap_err();
        assert!(error.contains("冲突"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        let conflict = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .find(|e| e.file_name().to_string_lossy().contains(".conflict-"))
            .unwrap()
            .path();
        assert_eq!(fs::read_to_string(&conflict).unwrap(), "proposed");
        #[cfg(unix)]
        assert_eq!(
            fs::metadata(conflict).unwrap().permissions().mode() & 0o777,
            0o600
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_late_in_place_save_to_the_displaced_inode_is_kept() {
        let dir = std::env::temp_dir().join(id());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("MEMORY.md");
        write_new(&path, "original").unwrap();
        let mut editor = OpenOptions::new().write(true).open(&path).unwrap();
        replace(&path, &read(&path).unwrap(), "new").unwrap();
        editor.seek(SeekFrom::Start(0)).unwrap();
        editor.write_all(b"late edit").unwrap();
        editor.sync_all().unwrap();
        assert!(
            replace(&path, &read(&path).unwrap(), "another")
                .unwrap_err()
                .contains("延迟")
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        assert!(
            fs::read_dir(&dir).unwrap().flatten().any(|e| e
                .file_name()
                .to_string_lossy()
                .contains(".conflict-")
                && fs::read_to_string(e.path()).unwrap() == "late edit")
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn restoration_failure_names_both_surviving_versions() {
        let dir = std::env::temp_dir().join(id());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("MEMORY.md");
        write_new(&path, "old").unwrap();
        let before = read(&path).unwrap();
        fs::write(&path, "external edit").unwrap();
        let mut calls = 0;
        let error = replace_with(&path, &before, "requested", |a, b| {
            calls += 1;
            if calls == 2 {
                return Err(std::io::Error::other("simulated filesystem failure"));
            }
            exchange(a, b)
        })
        .unwrap_err();
        let conflict = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .find(|e| e.file_name().to_string_lossy().contains(".conflict-"))
            .unwrap()
            .path();
        assert!(
            error.contains("恢复外部编辑失败")
                && error.contains(path.to_str().unwrap())
                && error.contains(conflict.to_str().unwrap())
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "requested");
        assert_eq!(fs::read_to_string(conflict).unwrap(), "external edit");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_exchange_and_verification_do_not_destroy_a_version() {
        let dir = std::env::temp_dir().join(id());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("PROFILE.md");
        write_new(&path, "initial").unwrap();
        let snapshot = read(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert!(
            replace(&path, &snapshot, "candidate")
                .unwrap_err()
                .contains("原子交换")
        );
        assert!(!path.exists());
        fs::write(&path, [0xff]).unwrap();
        assert!(
            replace(&path, &snapshot, "candidate")
                .unwrap_err()
                .contains("两个版本")
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "candidate");
        assert!(
            fs::read_dir(&dir)
                .unwrap()
                .flatten()
                .any(|e| fs::read(e.path()).unwrap() == [0xff])
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
