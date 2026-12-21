use personal::Settings;
use serde_json::Value;
use std::{
    io::Write,
    process::{Command, Stdio},
};

fn run(action: &str, settings: &Settings, input: &Value) -> Result<Value, String> {
    let mut command = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
    command.arg("connection").arg(action);
    if action != "discover" {
        command.current_dir(&settings.workspace);
        let profile = personal::data_dir().join("pi-profile");
        if settings.kernel == "pi"
            && settings.provider == "openai-codex"
            && profile.join("models.json").is_file()
        {
            command.env("PI_CODING_AGENT_DIR", profile);
        }
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动本地连接检查：{e}"))?;
    let input = serde_json::to_vec(input).map_err(|e| e.to_string())?;
    let written = child.stdin.take().unwrap().write_all(&input);
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    written.map_err(|e| e.to_string())?;
    serde_json::from_slice(&output.stdout).map_err(|e| format!("无效的连接检查响应：{e}"))
}

pub fn discover(settings: &Settings) -> Result<Vec<String>, String> {
    serde_json::from_value(run("discover", settings, &serde_json::json!(settings))?).map_err(|e| e.to_string())
}

pub fn metadata(settings: &Settings) -> Result<Value, String> {
    run("metadata", settings, &serde_json::json!(settings))
}

pub fn probe(settings: &Settings) -> Result<(), String> {
    run("probe", settings, &serde_json::json!(settings)).map(|_| ())
}

pub fn reconnect(settings: &Settings, dir: &std::path::Path, session: &str) -> Result<(), String> {
    if settings.kernel == "codex" {
        let path = dir.join(format!("codex-{session}.json"));
        match std::fs::read(path) {
            Ok(bytes) => {
                let state: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
                let thread = state["session"].as_str().filter(|id| !id.is_empty()).ok_or("缺少会话编号")?;
                let mut input = serde_json::json!(settings);
                input["resume_thread"] = serde_json::json!(thread);
                return run("resume", settings, &input).map(|_| ());
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    probe(settings)
}

pub fn inventory(settings: &Settings, profiles: &[crate::local_settings::AcpProfile]) -> Result<Vec<personal::LocalEngine>, String> {
    let input = serde_json::json!({"settings": settings, "profiles": profiles});
    serde_json::from_value(run("inventory", settings, &input)?).map_err(|e| e.to_string())
}

fn profile_models(settings: &Settings) -> Result<Vec<personal::EngineModel>, String> {
    serde_json::from_value(run("models", settings, &serde_json::json!(settings))?).map_err(|e| e.to_string())
}

/// A partial Pi catalog is usable for this request but must not replace a complete cache entry.
pub fn models(settings: &Settings) -> Result<(Vec<personal::EngineModel>, bool), String> {
    if settings.kernel == "claude" {
        // Claude Code only supports the CLI default. Login is checked by probe.
        return Ok((Vec::new(), true));
    }
    if settings.kernel != "pi" || !personal::data_dir().join("pi-profile/models.json").is_file() {
        return profile_models(settings).map(|rows| (rows, true));
    }
    // Runtime routes openai-codex through Jelli's private Pi profile.
    let mut alternate = settings.clone();
    alternate.model.clear();
    let private = settings.provider == "openai-codex";
    alternate.provider = if private { String::new() } else { "openai-codex".into() };
    let (selected, other) = std::thread::scope(|scope| {
        let other = std::thread::Builder::new().spawn_scoped(scope, || profile_models(&alternate));
        let selected = profile_models(settings);
        let other = match other {
            Ok(worker) => worker.join().unwrap_or_else(|_| Err("读取 Pi 备用配置失败".into())),
            Err(_) => profile_models(&alternate),
        };
        (selected, other)
    });
    let complete = selected.is_ok() && other.is_ok();
    let (selected_rows, error) = match selected {
        Ok(rows) => (rows, None),
        Err(error) => (Vec::new(), Some(error)),
    };
    let other_rows = other.unwrap_or_default();
    let (system_rows, private_rows) = if private { (other_rows, selected_rows) } else { (selected_rows, other_rows) };
    let available: Vec<_> = system_rows.into_iter().filter(|m| m.provider != "openai-codex")
        .chain(private_rows.into_iter().filter(|m| m.provider == "openai-codex")).collect();
    // A successful handshake with no selectable models still supports CLI defaults.
    if available.is_empty() && let Some(error) = error {
        return Err(error);
    }
    Ok((available, complete))
}
