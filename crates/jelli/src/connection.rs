use jelli::Settings;
use serde_json::Value;
use std::{
    io::Write,
    process::{Command, Stdio},
};

pub fn configure_pi(command: &mut Command, settings: &Settings, root: &std::path::Path) -> Result<(), String> {
    match settings.provider.as_str() {
        "openai" => {
            // Keep credentials out of argv and prevent ambient endpoint overrides.
            command.env("PI_CODING_AGENT_DIR", crate::openai_key::profile(root)?)
                .env_remove("OPENAI_API_KEY")
                .env_remove("OPENAI_BASE_URL")
                .env_remove("OPENAI_API_BASE");
        }
        "openai-codex" if root.join("pi-profile/models.json").is_file() => {
            command.env("PI_CODING_AGENT_DIR", root.join("pi-profile"));
        }
        _ => {}
    }
    Ok(())
}

pub fn check_pi_provider(requested: &str, actual: &str) -> Result<(), &'static str> {
    if requested == "openai" && actual != "openai" {
        return Err("OpenAI API 未使用指定的提供商，请检查引擎设置");
    }
    if requested != "openai" && actual == "openai" {
        return Err("Pi 默认使用 OpenAI API，请切换到 OpenAI API 或选择其他 Pi 模型");
    }
    Ok(())
}

fn run(action: &str, settings: &Settings, input: &Value) -> Result<Value, String> {
    let mut command = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
    command.arg("connection").arg(action);
    if action != "discover" {
        command.current_dir(&settings.workspace);
        if settings.kernel == "pi" && matches!(action, "probe" | "models") {
            configure_pi(&mut command, settings, &jelli::data_dir())?;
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
        return Err(crate::openai_key::safe_error(
            String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            settings.kernel == "pi" && settings.provider == "openai",
        ));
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

// Probing ACP via session/new cannot prove the active session is resumable.
// Check the recorded capabilities first, then let load/resume enforce them again.
pub fn validate_change(root: &std::path::Path, a: &crate::model::Member, next: &Settings) -> Result<(), String> {
    let old = &a.settings;
    if !crate::model::same_engine(old, next) || matches!(next.kernel.as_str(), "codex" | "pi") {
        return Ok(());
    }
    if old.thinking_effort != next.thinking_effort && !next.thinking_effort.is_empty() {
        return Err("此内核不支持所选思考强度".into());
    }
    if next.kernel == "claude" || old.acp_model == next.acp_model {
        return Ok(());
    }
    let path = root.join("agents").join(&a.id).join(format!("{}-{}.json", next.kernel, a.session));
    let state: Value = match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    if state["resumable"] == false {
        return Err("此 ACP 无法在原会话切换模型，请保留原模型".into());
    }
    if next.acp_model.is_empty() && state["default_model"].as_str().unwrap_or_default().is_empty() {
        return Err("此 ACP 未提供会话默认模型，请明确选择模型".into());
    }
    Ok(())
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

pub fn inventory(settings: &Settings, profiles: &[crate::local_settings::AcpProfile]) -> Result<Vec<jelli::LocalEngine>, String> {
    let input = serde_json::json!({"settings": settings, "profiles": profiles});
    serde_json::from_value(run("inventory", settings, &input)?).map_err(|e| e.to_string())
}

pub fn models(settings: &Settings) -> Result<(Vec<jelli::EngineModel>, bool), String> {
    if settings.kernel == "claude" {
        // Claude Code only supports the CLI default. Login is checked by probe.
        return Ok((Vec::new(), true));
    }
    let mut rows: Vec<jelli::EngineModel> =
        serde_json::from_value(run("models", settings, &serde_json::json!(settings))?)
            .map_err(|e| e.to_string())?;
    if settings.kernel == "pi" {
        let api = settings.provider == "openai";
        rows.retain(|model| (model.provider == "openai") == api);
        // Removing or replacing a key must immediately invalidate the API catalog.
        return Ok((rows, !api));
    }
    Ok((rows, true))
}
