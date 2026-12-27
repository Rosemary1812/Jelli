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
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = crate::platform::spawn_adapter(&mut command)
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
    let mut state: Value = match std::fs::read(&path) {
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
    // Older bindings have no selected-model field. Preserve the previous
    // selection before changing it so the adapter can check live capabilities
    // without creating a separate session or asking for a throwaway turn.
    if state["acp_model"].is_null() {
        if a.sending() { return Err("请等旧版会话的当前回合结束后再切换模型".into()); }
        if !state.is_object() { return Err("原会话记录无效".into()); }
        state["acp_model"] = serde_json::json!(old.acp_model);
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut tmp, &state).map_err(|e| e.to_string())?;
        tmp.persist(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn writer_error(thread: &str) -> String {
    format!("thread {thread} already has an active writer")
}

pub struct CodexFork {
    pub source_thread: String,
    pub thread: String,
    pub session: String,
    schema: Value,
    overrides: Value,
}

impl CodexFork {
    pub fn save(&self, dir: &std::path::Path) -> Result<(), String> {
        // The fork has native history and inherited dynamic tools, but no usage
        // has been billed to this binding yet. Never overwrite the source file.
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut tmp, &serde_json::json!({
            "tool_schema": self.schema, "session": self.thread, "overrides":self.overrides,
        })).map_err(|e| e.to_string())?;
        tmp.persist_noclobber(dir.join(format!("codex-{}.json", self.session)))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

pub fn reconnect(
    settings: &Settings,
    dir: &std::path::Path,
    session: &str,
    permission: crate::model::Permission,
    error: &str,
    fork: bool,
    automatic: bool,
) -> Result<Option<CodexFork>, String> {
    if settings.kernel != "codex" {
        if fork { return Err("只有 Codex 会话可以创建分支".into()); }
        // Claude auth and Pi's --no-session probe only check engine readiness.
        if matches!(settings.kernel.as_str(), "pi" | "claude") {
            return probe(settings).map(|_| None);
        }
    }
    let path = dir.join(format!("{}-{session}.json", settings.kernel));
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !fork
            && !error.ends_with(" already has an active writer") => {
            return probe(settings).map(|_| None);
        }
        Err(e) => return Err(format!("无法读取原会话：{e}")),
    };
    let state: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let source_thread = crate::required(&state, "session")?;
    if settings.kernel != "codex" {
        let mut input = serde_json::json!(settings);
        input["resume_thread"] = serde_json::json!(source_thread);
        input["permission"] = serde_json::json!(permission);
        input["previous_permission"] = state["permission_mode"].clone();
        run("resume", settings, &input)?;
        return Ok(None);
    }
    if (fork || error.ends_with(" already has an active writer")) && error != writer_error(&source_thread) {
        return Err("会话占用状态已变化，请刷新后重试".into());
    }
    let mut input = serde_json::json!(settings);
    input["resume_thread"] = serde_json::json!(source_thread);
    input["permission"] = serde_json::json!(permission);
    input["automatic"] = serde_json::json!(automatic);
    input["tool_schema"] = state["tool_schema"].clone();
    let result = run(if fork { "fork" } else { "resume" }, settings, &input)?;
    if !fork { return Ok(None); }
    let thread = result.as_str().ok_or("缺少分支编号")?.to_owned();
    Ok(Some(CodexFork { source_thread, thread, session: crate::id(), schema: input["tool_schema"].clone(),
        overrides: state["overrides"].clone() }))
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
