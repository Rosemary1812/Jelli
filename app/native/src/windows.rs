use std::{os::windows::ffi::OsStrExt, path::Path, ptr::null};
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

fn viewable(path: &Path) -> bool {
    // ShellExecute may run the file itself. Unknown and executable types are reveal-only.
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

pub fn open(path: &Path, reveal: bool) -> Result<(), String> {
    // canonicalize() returns verbatim paths, which Explorer cannot select.
    let path = dunce::simplified(path);
    if !path.is_absolute()
        || !matches!(path.components().next(),
        Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
    {
        return Err("仅支持本地附件".into());
    }
    if reveal || !viewable(path) {
        let system = std::env::var_os("SystemRoot").ok_or("找不到资源管理器")?;
        std::process::Command::new(Path::new(&system).join("explorer.exe"))
            .arg("/select,")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    // No shell command construction or parameters. 'open' uses the user's file association.
    let status = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::w!("open"),
            name.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    if status as isize <= 32 {
        return Err("无法打开文件，请检查默认应用".into());
    }
    Ok(())
}

#[test]
fn executable_attachments_are_reveal_only() {
    for name in [
        "a.exe",
        "a.txt.lnk",
        "a.CmD",
        "a.url",
        "a.ps1",
        "a.hta",
        "a.scr",
        "a.js",
    ] {
        assert!(!viewable(Path::new(name)));
    }
    assert!(viewable(Path::new("文 档.PDF")));
}

/// Desktop launches do not inherit a terminal's proxy settings. Mirror a simple
/// loopback proxy only. Never override explicit CLI routing or interpret a PAC.
pub fn configure_daemon(command: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::{
        Foundation::GlobalFree,
        Networking::WinHttp::{
            WINHTTP_CURRENT_USER_IE_PROXY_CONFIG, WinHttpGetIEProxyConfigForCurrentUser,
        },
        System::Threading::CREATE_NO_WINDOW,
    };
    command.creation_flags(CREATE_NO_WINDOW);
    if ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]
        .iter()
        .any(|key| std::env::var_os(key).is_some())
    {
        return;
    }
    let mut config = WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default();
    // WinHTTP returns NUL-terminated strings owned by the caller on success.
    unsafe {
        if WinHttpGetIEProxyConfigForCurrentUser(&mut config) == 0 {
            return;
        }
        let string = |ptr: *const u16| {
            let mut len = 0;
            if !ptr.is_null() {
                while *ptr.add(len) != 0 {
                    len += 1
                }
            }
            if len == 0 {
                String::new()
            } else {
                String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
            }
        };
        if config.lpszAutoConfigUrl.is_null() {
            let proxy = string(config.lpszProxy);
            let bypass = string(config.lpszProxyBypass);
            if let Some(url) = local_proxy(&proxy) {
                let mut exceptions = vec!["localhost", "127.0.0.1", "::1"];
                exceptions.extend(
                    bypass
                        .split(';')
                        .map(str::trim)
                        .filter(|v| !v.is_empty() && *v != "<local>")
                        .map(|v| v.trim_start_matches("*.")),
                );
                command
                    .env("HTTP_PROXY", &url)
                    .env("HTTPS_PROXY", url)
                    .env("NO_PROXY", exceptions.join(","));
            }
        }
        for ptr in [
            config.lpszProxy,
            config.lpszProxyBypass,
            config.lpszAutoConfigUrl,
        ] {
            if !ptr.is_null() {
                GlobalFree(ptr.cast());
            }
        }
    }
}

fn local_proxy(proxy: &str) -> Option<String> {
    let addr = proxy
        .strip_prefix("http://")
        .unwrap_or(proxy)
        .parse::<std::net::SocketAddr>()
        .ok()?;
    (addr.ip().is_loopback() && addr.port() != 0).then(|| format!("http://{addr}"))
}

#[test]
fn only_simple_local_proxy_settings_are_inherited() {
    assert_eq!(
        local_proxy("127.0.0.1:8080").as_deref(),
        Some("http://127.0.0.1:8080")
    );
    for setting in [
        "",
        "192.0.2.1:80",
        "127.0.0.1:0",
        "https=127.0.0.1:8080",
        "http://user@127.0.0.1:80",
    ] {
        assert!(local_proxy(setting).is_none());
    }
}
