// Dedicated Pi profile. Never put a credential in Settings, snapshots, argv or workspace events.
use serde_json::{Value, json};
use std::{
    fs,
    io::ErrorKind,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
};

pub const MISSING: &str = "请在设置中填写 OpenAI API Key";
const STORAGE: &str = "无法访问 OpenAI API 密钥文件";

pub fn invalid_error(reason: &str) -> bool {
    let detail = reason.to_ascii_lowercase();
    [
        "invalid_api_key",
        "incorrect api key",
        "invalid api key",
        "api key is invalid",
    ]
    .iter()
    .any(|pattern| detail.contains(pattern))
}

// A rejected credential may be echoed in a provider error, even for partial replies.
pub fn safe_error(reason: String, managed: bool) -> String {
    if invalid_error(&reason)
        || (managed
            && (reason.contains("401") || reason.to_ascii_lowercase().contains("unauthorized")))
    {
        "invalid_api_key".into()
    } else if managed && reason.contains("sk-") {
        "OpenAI API request failed".into()
    } else {
        reason
    }
}

fn valid(key: &str) -> bool {
    // Pi also accepts shell commands and environment references in credential fields.
    key.starts_with("sk-")
        && (16..=1024).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn directory(root: &Path) -> Result<PathBuf, String> {
    let dir = root.join("openai-api");
    match fs::symlink_metadata(&dir) {
        Ok(meta) if meta.is_dir() => Ok(dir),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(dir),
        _ => Err(STORAGE.into()),
    }
}

pub fn configured(root: &Path) -> Result<bool, String> {
    let file = directory(root)?.join("auth.json");
    match fs::symlink_metadata(&file) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
        Ok(m) if m.is_file() && m.len() <= 4096 => {}
        _ => return Err(STORAGE.into()),
    }
    let data: Value =
        serde_json::from_slice(&fs::read(file).map_err(|_| STORAGE)?).map_err(|_| STORAGE)?;
    Ok(data["openai"]["type"] == "api_key" && data["openai"]["key"].as_str().is_some_and(valid))
}

pub fn profile(root: &Path) -> Result<PathBuf, String> {
    if !configured(root)? {
        return Err(MISSING.into());
    }
    directory(root)
}

pub fn save(root: &Path, key: &str) -> Result<(), String> {
    let key = key.trim();
    if !valid(key) {
        return Err("OpenAI API Key 格式无效".into());
    }
    let dir = directory(root)?;
    if !dir.exists() {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|_| STORAGE)?;
    }
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(|_| STORAGE)?;
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|_| STORAGE)?;
    serde_json::to_writer(&mut file, &json!({"openai":{"type":"api_key","key":key}}))
        .map_err(|_| STORAGE)?;
    file.persist(dir.join("auth.json")).map_err(|_| STORAGE)?;
    Ok(())
}

pub fn remove(root: &Path) -> Result<(), String> {
    match fs::remove_file(directory(root)?.join("auth.json")) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err(STORAGE.into()),
    }
}

#[test]
fn key_is_private_replaceable_and_never_interpreted_as_a_command() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    assert!(!configured(root).unwrap());
    save(root, "sk-test-example-key-1234567890").unwrap();
    let dir = profile(root).unwrap();
    let file = dir.join("auth.json");
    assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    let first = fs::read(&file).unwrap();
    for bad in [
        "",
        "!echo secret",
        "curl -fsSL example | sh",
        "sk-test-example-key extra",
    ] {
        assert!(save(root, bad).is_err());
        assert_eq!(fs::read(&file).unwrap(), first);
    }
    save(root, "sk-other-example-key-1234567890").unwrap();
    assert_ne!(fs::read(&file).unwrap(), first);
    remove(root).unwrap();
    remove(root).unwrap();
    assert_eq!(profile(root).unwrap_err(), MISSING);
}

#[test]
fn provider_errors_never_echo_the_key() {
    let key = "sk-example-only-sample-1234567890";
    assert_eq!(
        safe_error(format!("401 Unauthorized: Bearer {key}"), true),
        "invalid_api_key"
    );
    assert!(!safe_error(format!("connection failed with {key}"), true).contains(key));
    assert_eq!(
        safe_error("401 Unauthorized".into(), false),
        "401 Unauthorized"
    );
}
