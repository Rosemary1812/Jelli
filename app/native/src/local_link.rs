use std::path::{Path, PathBuf};

fn viewable(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "txt"
            | "md"
            | "pdf"
            | "json"
            | "csv"
            | "docx"
            | "xlsx"
            | "pptx"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "bmp"
            | "gif"
            | "heic"
            | "mp3"
            | "wav"
            | "m4a"
            | "mp4"
            | "mov"
            | "webm"
    )
}

pub fn resolve(target: &str) -> Result<PathBuf, String> {
    let path = if (target.starts_with('/') && !target.starts_with("//"))
        || (cfg!(windows) && target.as_bytes().get(1) == Some(&b':'))
    {
        let raw = PathBuf::from(target);
        if raw.exists() {
            raw
        } else {
            nsh_core::access::file_url_path(&format!("file://{target}")).unwrap_or(raw)
        }
    } else {
        nsh_core::access::file_url_path(target).ok_or("只支持本机绝对路径")?
    };
    if !path.is_absolute() {
        return Err("只支持本机绝对路径".into());
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
    {
        return Err("只支持本机绝对路径".into());
    }
    let path = path
        .canonicalize()
        .map_err(|_| "找不到此文件，可能已移走或删除")?;
    if !local_volume(&path) {
        return Err("只支持本机文件".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if path
            .metadata()
            .map_err(|e| e.to_string())?
            .permissions()
            .mode()
            & 0o111
            != 0
        {
            return Err("不支持打开可执行文件".into());
        }
    }
    if !path.is_file() || !viewable(&path) {
        return Err("不支持打开此类型的文件".into());
    }
    Ok(path)
}

pub fn open_with(
    target: &str,
    opener: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let path = resolve(target)?;
    opener(&path)
}

#[cfg(target_os = "macos")]
fn local_volume(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(name) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // statfs writes the structure on success; reject paths whose volume cannot be checked.
    unsafe {
        libc::statfs(name.as_ptr(), info.as_mut_ptr()) == 0
            && (info.assume_init().f_flags & (libc::MNT_LOCAL as u32)) != 0
    }
}

#[cfg(windows)]
fn local_volume(path: &Path) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows_sys::Win32::System::WindowsProgramming::{
        DRIVE_NO_ROOT_DIR, DRIVE_REMOTE, DRIVE_UNKNOWN,
    };
    let Some(std::path::Component::Prefix(prefix)) = dunce::simplified(path).components().next()
    else {
        return false;
    };
    let std::path::Prefix::Disk(letter) = prefix.kind() else {
        return false;
    };
    let root: Vec<u16> = format!("{}:\\", letter as char)
        .encode_utf16()
        .chain([0])
        .collect();
    let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
    !matches!(kind, DRIVE_REMOTE | DRIVE_NO_ROOT_DIR | DRIVE_UNKNOWN)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn local_volume(_: &Path) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn absolute_markdown_path_reaches_opener_and_propagates_failure() {
        let dir = std::env::temp_dir().join(format!("jelli-boundary-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("中文 资料.md");
        std::fs::write(&file, "example").unwrap();
        let mut calls = Vec::new();
        open_with(file.to_str().unwrap(), |path| {
            calls.push(path.to_owned());
            Ok(())
        })
        .unwrap();
        assert_eq!(calls, [file.canonicalize().unwrap()]);
        assert_eq!(
            open_with(file.to_str().unwrap(), |_| Err("open failed".into())),
            Err("open failed".into())
        );
        let mut called = false;
        assert!(
            open_with(dir.join("missing.md").to_str().unwrap(), |_| {
                called = true;
                Ok(())
            })
            .is_err()
        );
        assert!(!called);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn accepts_only_existing_local_documents() {
        let dir = std::env::temp_dir().join(format!("jelli-link-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("中文 空格.md");
        std::fs::write(&file, "test").unwrap();
        assert_eq!(
            resolve(file.to_str().unwrap()).unwrap(),
            file.canonicalize().unwrap()
        );
        #[cfg(unix)]
        {
            let encoded = format!(
                "file://{}/%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC.md",
                dir.display()
            );
            assert_eq!(resolve(&encoded).unwrap(), file.canonicalize().unwrap());
            let raw_encoded = format!(
                "{}/%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC.md",
                dir.display()
            );
            assert_eq!(resolve(&raw_encoded).unwrap(), file.canonicalize().unwrap());
        }
        for invalid in [
            "file://remote/share/a.md",
            "https://example.com/a.md",
            "relative.md",
            "/tmp/no-such-jelli-file.md",
        ] {
            assert!(resolve(invalid).is_err(), "{invalid}");
        }
        let executable = dir.join("run.command");
        std::fs::write(&executable, "test").unwrap();
        assert!(resolve(executable.to_str().unwrap()).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
