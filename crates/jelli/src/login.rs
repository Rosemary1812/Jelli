use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn access() -> Result<()> {
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::home_dir().unwrap_or_default().join(".codex")
        });
    let data: Value = serde_json::from_slice(&fs::read(home.join("auth.json"))?)?;
    let access = data["tokens"]["access_token"]
        .as_str()
        .ok_or("Run codex login first.")?;
    let payload = access.split('.').nth(1).ok_or("Invalid Codex login")?;
    let claims: Value =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload.trim_end_matches('='))?)?;
    if claims["exp"].as_u64().unwrap_or_default()
        <= SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() + 60
    {
        return Err("Codex login needs refresh. Open Codex, then reconnect Jelli.".into());
    }
    println!("{access}");
    Ok(())
}

fn managed(key: &Value) -> bool {
    let key = key.as_str().unwrap_or_default();
    (key.starts_with("!python3 ")
        && key
            .trim_end_matches(['\'', '"'])
            .ends_with("/codex-access.py"))
        || (cfg!(windows) && key.starts_with("!\"") && key.ends_with("\\jelli-daemon.exe\" codex-access"))
        || (key.starts_with("!'") && (key.ends_with("/personal-daemon' codex-access") || key.ends_with("/jelli-daemon' codex-access")))
}

fn save(path: &Path, value: &Value) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    serde_json::to_writer_pretty(&mut file, value)?;
    file.persist(path)?;
    Ok(())
}

fn read(path: &Path) -> Result<Value> {
    match fs::read(path) {
        Ok(bytes) if !bytes.iter().all(u8::is_ascii_whitespace) => {
            let value: Value = serde_json::from_slice(&bytes)?;
            if !value.is_object() {
                return Err("Invalid Pi profile".into());
            }
            Ok(value)
        }
        Ok(_) => Ok(json!({})),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e.into()),
    }
}

pub fn configure(root: &Path, install: bool) -> Result<()> {
    let dir = root.join("pi-profile");
    if !install && !dir.exists() {
        return Ok(());
    }
    platform::private_dir(&dir)?;
    let models = dir.join("models.json");
    let auth = dir.join("auth.json");
    let mut config = read(&models)?;
    let mut credentials = read(&auth)?;
    let key = &config["providers"]["openai-codex"]["apiKey"];
    let old = &credentials["openai-codex"];
    let legacy = old["type"] == "api_key" && managed(&old["key"]);
    #[cfg(windows)]
    let helper = {
        let path = std::env::current_exe()?;
        let program = path.to_str().ok_or("无法读取登录助手路径")?;
        if program.contains(['%', '!', '"']) {
            return Err("登录助手路径包含不支持的命令字符".into());
        }
        json!(format!(r#"!"{program}" codex-access"#))
    };
    #[cfg(unix)]
    let helper = json!(format!(
        "!'{}' codex-access",
        std::env::current_exe()?
            .display()
            .to_string()
            .replace('\'', "'\\''")
    ));
    if (install || managed(key) || (legacy && key.is_null())) && key != &helper {
        let providers = config
            .as_object_mut()
            .unwrap()
            .entry("providers")
            .or_insert(json!({}));
        let provider = providers
            .as_object_mut()
            .ok_or("Invalid Pi providers")?
            .entry("openai-codex")
            .or_insert(json!({}));
        provider
            .as_object_mut()
            .ok_or("Invalid Pi provider")?
            .insert("apiKey".into(), helper);
        save(&models, &config)?;
    }
    if legacy
        || (install && (!auth.exists() || fs::read(&auth)?.iter().all(u8::is_ascii_whitespace)))
    {
        credentials.as_object_mut().unwrap().remove("openai-codex");
        save(&auth, &credentials)?;
    }
    Ok(())
}

#[test]
fn upgrade_preserves_custom_login_and_other_providers() -> Result<()> {
    let root = tempfile::tempdir()?;
    let dir = root.path().join("pi-profile");
    fs::create_dir(&dir)?;
    let models = dir.join("models.json");
    let auth = dir.join("auth.json");
    let legacy = "!python3 '/old app/codex-access.py'";
    save(
        &models,
        &json!({"providers":{"openai-codex":{"apiKey":legacy,"models":[]},"other":42}}),
    )?;
    save(
        &auth,
        &json!({"openai-codex":{"type":"api_key","key":legacy},"other":1}),
    )?;
    configure(root.path(), false)?;
    let mut value = read(&models)?;
    assert_eq!(value["providers"]["other"], 42);
    assert_eq!(read(&auth)?, json!({"other":1}));
    let key = &mut value["providers"]["openai-codex"]["apiKey"];
    assert!(key.as_str().unwrap().ends_with(" codex-access"));
    *key = json!("!my-login");
    save(&models, &value)?;
    configure(root.path(), false)?;
    assert_eq!(read(&models)?, value);
    Ok(())
}
