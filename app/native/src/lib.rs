mod diagnostics;
mod local_link;
#[cfg(windows)]
mod windows;
#[cfg(any(test, target_os = "macos"))]
mod desktop_policy;
#[cfg(target_os = "macos")]
mod interaction_macos;
use diagnostics::request;
mod drafts;
use drafts::DRAFTS;
use nsh_core::prelude::*;
use jelli::{EngineModel, LocalEngine, Settings, Snapshot, UsageRow};
use serde_json::{Value, json};
async fn call(method: &'static str, args: Value) -> Result<(), String> {
    blocking(move || request(method, args).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?
}
async fn telegram(method: &'static str, args: Value) -> Result<String, String> {
    blocking(move || request(method, args).map(|status| status.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
#[derive(JsObject)]
pub struct AssistantEngine {
    pub engine: String,
    pub kernel: String,
    pub override_model: bool,
    pub model: String,
    pub provider: String,
}

#[derive(JsObject)]
pub struct HistoryCursor {
    pub sequence: u32,
    pub start: u32,
    pub end: u32,
    pub epoch: u32,
}

/// Native access to the local Jelli coordinator.
#[module]
pub struct Jelli;
#[module]
impl Jelli {
    /// Start the bundled coordinator when the native app is opened directly.
    pub async fn start() -> Result<(), String> {
        blocking(|| {
            #[cfg(not(windows))]
            record_launch();
            let executable = std::env::current_exe().map_err(|e| e.to_string())?;
            let bin = executable.parent().ok_or("找不到客户端目录")?;
            let daemon = bin.join(format!("jelli-daemon{}", std::env::consts::EXE_SUFFIX));
            if request("snapshot", json!({"probe":true})).is_ok_and(|state| jelli::compatible_daemon(&state)) {
                return Ok(());
            }
            if let Some(dev_daemon) = jelli::env_os("JELLI_DAEMON") {
                return ensure(std::process::Command::new(dev_daemon));
            }
            if !daemon.is_file() {
                return Err(if cfg!(windows) {
                    "找不到 jelli-daemon.exe，请完整解压 Jelli 或使用 python scripts/windows.py run 启动开发版。"
                } else {
                    "找不到本地后台，请使用 scripts/dev run 启动开发版。"
                }.into());
            }
            let root = jelli::data_dir();
            std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
            #[cfg(windows)]
            let resources = bin.join("resources");
            #[cfg(not(windows))]
            let resources = bin.parent().ok_or("找不到应用资源")?.join("Resources");
            #[cfg(not(windows))]
            let home = std::env::var("HOME").unwrap_or_default();
            #[cfg(not(windows))]
            let path = format!("{home}/.local/bin:{home}/.grok/bin:{home}/.local/share/fnm/aliases/default/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:{}", std::env::var("PATH").unwrap_or_default());
            let mut command = std::process::Command::new(daemon);
            #[cfg(not(windows))]
            command.env("PATH", path);
            command.env("JELLI_EXTENSION", resources.join("extensions/coordinator.mjs"));
            ensure(command)
        }).await.map_err(|e| e.to_string())??;
        // The Windows daemon validates a new workspace before any client
        // creates diagnostic files or other private data in that directory.
        #[cfg(windows)]
        record_launch();
        Ok(())
    }
    /// Record a whitelisted UI milestone without waiting for disk or the daemon.
    pub fn trace_interaction(stage: String, detail: String, ms: u32) {
        diagnostics::interaction(&stage, &detail, ms);
    }
    /// Inspect local responsiveness even when the daemon is unavailable.
    pub async fn interaction_log(action: String) -> Result<String, String> {
        blocking(move || diagnostics::log(action)).await.map_err(|e| e.to_string())?
    }
    pub async fn debug_events(action: String) -> Result<String, String> {
        blocking(move || request("debug_events", json!({"action":action})).map(|v| v.to_string()))
            .await.map_err(|e| e.to_string())?
    }
    /// Read the persisted state through the local daemon.
    pub async fn snapshot(agent_id: String) -> Result<Snapshot, String> {
        blocking(move || {
            serde_json::from_value(request("snapshot", json!({"agentId":agent_id,"includeExchanges":true}))?).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    /// Read one visible task's own execution transcript without switching conversations.
    pub async fn task_detail(agent_id: String, id: String) -> Result<jelli::TaskDetail, String> {
        blocking(move || serde_json::from_value(request("task_detail", json!({"agentId":agent_id,"id":id}))?)
            .map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
    }
    /// Wait on the workspace version, independently of user-initiated reads.
    pub async fn wait_for_change(sequence: u32) -> Result<u32, String> {
        blocking(move || {
            serde_json::from_value(request("snapshot_wait", json!({"knownSequence": sequence}))?)
                .map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())?
    }

    /// Retrieve one older page of a quoted conversation at the same history revision.
    pub async fn thread_page(
        agent_id: String, root: String, epoch: u32, before: u32,
    ) -> Result<Option<jelli::ThreadPage>, String> {
        blocking(move || {
            let args = json!({"agentId": agent_id, "root": root, "epoch": epoch, "before": before});
            serde_json::from_value(request("thread_page", args)?).map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())?
    }

    /// Return only changes since the cursor or a page of earlier messages.
    pub async fn desktop_snapshot(
        agent_id: String, older: bool, anchor: String, cursor: Option<HistoryCursor>,
    ) -> Result<Option<jelli::DesktopPage>, String> {
        blocking(move || {
            let mut args = json!({"agentId": agent_id, "includeExchanges": true, "desktop": true, "older": older, "anchor": anchor});
            if let Some(c) = cursor {
                args["supportsContextDelta"] = json!(true);
                args["knownSequence"] = json!(c.sequence);
                args["cursor"] = json!({"start":c.start, "end":c.end, "epoch":c.epoch});
            }
            serde_json::from_value(request("snapshot", args)?).map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())?
    }

    /// Enable or disable the experimental decision channel in this workspace.
    pub async fn channel_set_enabled(enabled: bool) -> Result<(), String> {
        call("channel_set_enabled", json!({"enabled": enabled})).await
    }
    pub async fn channel_read() -> Result<String, String> {
        blocking(|| request("channel_read", json!({})).map(|v| v.to_string()))
            .await.map_err(|e| e.to_string())?
    }
    pub async fn channel_send(request_id: String, text: String, reply_to: String, visible_seq: u32) -> Result<String, String> {
        blocking(move || request("channel_send", json!({
            "request_id":request_id, "text":text, "reply_to":reply_to, "visible_seq":visible_seq
        })).map(|v| v.to_string())).await.map_err(|e| e.to_string())?
    }
    /// Search visible conversations, tasks and file names in the local workspace.
    pub async fn workspace_search(query: String, limit: Option<u32>) -> Result<Vec<jelli::SearchHit>, String> {
        blocking(move || serde_json::from_value(request("workspace_search", json!({"query": query, "limit": limit}))?)
            .map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
    }
    pub async fn set_engine_enabled(id: String, enabled: bool) -> Result<(), String> {
        call("set_engine_enabled", json!({"id": id, "enabled": enabled})).await
    }
    /// Report whether this workspace has a separate OpenAI API key. Never return the key.
    pub async fn has_open_ai_key() -> Result<bool, String> {
        blocking(|| request("has_open_ai_key", json!({})).map(|v| v == true))
            .await.map_err(|e| e.to_string())?
    }
    /// Replace the workspace's OpenAI credential without changing the Codex login.
    pub async fn save_open_ai_key(key: String) -> Result<(), String> {
        call("save_open_ai_key", json!({"key": key})).await
    }
    /// Remove only the standalone OpenAI API credential.
    pub async fn remove_open_ai_key() -> Result<(), String> {
        call("remove_open_ai_key", json!({})).await
    }
    /// Enable or pause the Telegram experiment for this workspace.
    pub async fn telegram_set_enabled(enabled: bool) -> Result<(), String> {
        call("telegram_set_enabled", json!({"enabled": enabled})).await
    }
    /// Read the connection status and topic bindings without returning the token.
    pub async fn telegram_status() -> Result<String, String> {
        telegram("telegram_status", json!({})).await
    }
    /// Connect a dedicated bot and start one-time pairing.
    pub async fn telegram_connect(token: String) -> Result<String, String> {
        telegram("telegram_connect", json!({"token": token})).await
    }
    /// Replace the previous pairing code with a fresh one.
    pub async fn telegram_pair() -> Result<String, String> {
        telegram("telegram_pair", json!({})).await
    }
    /// Revoke the connected account and erase the bot credential.
    pub async fn telegram_disconnect() -> Result<String, String> {
        telegram("telegram_disconnect", json!({})).await
    }
    /// Confirm the exact replacement session before resuming a topic.
    pub async fn telegram_resume(agent_id: String, session_id: String) -> Result<String, String> {
        telegram("telegram_resume", json!({"agentId": agent_id, "sessionId": session_id})).await
    }
    /// Start a known local engine installer. The daemon owns its lifetime.
    pub async fn install_engine(id: String) -> Result<(), String> {
        call("install_engine", json!({"id": id})).await
    }
    /// Cancel an installation started by this workspace.
    pub async fn cancel_engine_install(id: String) -> Result<(), String> {
        call("cancel_engine_install", json!({"id": id})).await
    }
    /// Read the current installation states keyed by engine ID.
    pub async fn engine_install_status() -> Result<String, String> {
        blocking(|| request("engine_install_status", json!({})).map(|v| v.to_string()))
            .await.map_err(|e| e.to_string())?
    }
    /// Read the fixed installation commands available on this host.
    pub async fn engine_install_commands() -> Result<String, String> {
        blocking(|| request("engine_install_commands", json!({})).map(|v| v.to_string()))
            .await.map_err(|e| e.to_string())?
    }
    pub async fn local_engines() -> Result<Vec<LocalEngine>, String> {
        blocking(|| serde_json::from_value(request("local_engines", json!({}))?).map_err(|e| e.to_string()))
            .await.map_err(|e| e.to_string())?
    }
    pub async fn engine_metadata(id: String) -> Result<jelli::EngineMetadata, String> {
        blocking(move || serde_json::from_value(request("engine_metadata", json!({"id": id}))?).map_err(|e| e.to_string()))
            .await.map_err(|e| e.to_string())?
    }
    pub async fn diagnose_local_engine(id: String) -> Result<(), String> {
        call("diagnose_local_engine", json!({"id": id})).await
    }
    pub async fn save_local_engine(id: String, name: String, command: String, args: Vec<String>, model: String) -> Result<String, String> {
        blocking(move || serde_json::from_value(request("save_local_engine", json!({
            "id": id, "name": name, "command": command, "args": args, "model": model
        }))?).map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
    }
    pub async fn local_usage() -> Result<Vec<UsageRow>, String> {
        blocking(|| serde_json::from_value(request("local_usage", json!({}))?).map_err(|e| e.to_string()))
            .await.map_err(|e| e.to_string())?
    }
    /// List local engines available for the selected assistant.
    pub async fn discover_agents(agent_id: String) -> Result<Vec<String>, String> {
        blocking(move || {
            serde_json::from_value(request("discover_agents", json!({"agentId":agent_id}))?)
                .map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())?
    }
    /// Read the skills available to this assistant, never from a client-supplied directory.
    pub async fn agent_skills(agent_id: String) -> Result<Vec<jelli::AgentSkill>, String> {
        blocking(move || serde_json::from_value(request("agent_skills", json!({"agentId":agent_id}))?)
            .map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
    }
    /// Read the models and reasoning levels reported by the selected engine.
    pub async fn engine_models(agent_id: String, settings: Settings) -> Result<Vec<EngineModel>, String> {
        blocking(move || {
            let mut args = json!(settings);
            args["agentId"] = json!(agent_id);
            serde_json::from_value(request("engine_models", args)?).map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())?
    }
    /// Verify and apply a new engine to this assistant.
    pub async fn switch_engine(agent_id: String, settings: Settings) -> Result<(), String> {
        let mut args = json!(settings);
        args["agentId"] = json!(agent_id);
        call("switch_engine", args).await
    }
    /// Verify the selected local engine before naming or migrating the assistant.
    pub async fn connect_agent(agent_id: String, settings: Settings) -> Result<String, String> {
        blocking(move || {
            let mut args = json!(settings);
            args["agentId"] = json!(agent_id);
            serde_json::from_value(request("connect_agent", args)?).map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())?
    }
    /// Finish setup using the connection verified for this assistant.
    pub async fn complete_setup(agent_id: String, settings: Settings, connection: String) -> Result<(), String> {
        let mut args = json!(settings);
        args["agentId"] = json!(agent_id);
        args["connection"] = json!(connection);
        call("complete_setup", args).await
    }
    /// Create a stable id before submitting input.
    pub fn new_id() -> String {
        uuid::Uuid::new_v4().to_string()
    }
    /// Queue user input with a stable id and optional quote identity.
    pub async fn send(agent_id: String, id: String, text: String, reply_to: String, send_mode: String) -> Result<(), String> {
        call("chat", json!({"agentId":agent_id,"id":id,"text":text,"replyTo":reply_to,"sendMode":send_mode})).await
    }
    /// Submit one explicitly confirmed GenUI action to its owning session.
    pub async fn submit_ui(agent_id: String, ui_id: String, revision: u32, event_id: String, action: String, data: String) -> Result<(), String> {
        if data.len() > 24 * 1024 { return Err("页面数据超过 24 KB".into()); }
        let data: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
        call("ui_submit", json!({"agentId":agent_id,"ui_id":ui_id,"revision":revision,"event_id":event_id,"action":action,"data":data})).await
    }
    /// Continue saved guidance after reviewing the previous execution.
    pub async fn resume_guidance(agent_id: String, id: String) -> Result<(), String> {
        call("resume_guidance", json!({"agentId":agent_id,"id":id})).await
    }
    /// Stop the active reply and retain unsent guidance.
    pub async fn stop(agent_id: String) -> Result<(), String> {
        call("main_stop", json!({"agentId":agent_id})).await
    }
    /// Replace the coordinator connection without replaying unconfirmed inputs.
    pub async fn reconnect(agent_id: String) -> Result<(), String> {
        call("main_restart", json!({"agentId":agent_id})).await
    }
    /// Set the workspace default for newly created agents.
    pub async fn set_default_agent_permission(mode: String) -> Result<(), String> {
        call("set_default_agent_permission", json!({"mode": mode})).await
    }
    /// Verify an existing session or explicitly continue under a new binding.
    pub async fn recover_session(agent_id: String, session: String, fresh: bool, fork: bool, expected_writer: String) -> Result<(), String> {
        call("recover_session", json!({"agentId":agent_id,"session":session,"fresh":fresh,"fork":fork,"expected_writer":expected_writer})).await
    }
    /// Set the requested permission mode for future turns of this chat.
    pub async fn set_permission(agent_id: String, mode: String) -> Result<(), String> {
        call("set_permission", json!({"agentId":agent_id, "mode":mode})).await
    }
    /// Apply a change against the version shown in Activity.
    pub async fn change_schedule(agent_id: String, id: String, version: u32, operation: String, value: String) -> Result<(), String> {
        let mut args = json!({"agentId":agent_id,"id":id,"version":version});
        let method = match operation.as_str() {
            "toggle" => {
                args["enabled"] = json!(value.parse::<bool>().map_err(|_|"无效开关状态")?);
                "routine_set_enabled"
            }
            "prompt" => {
                args["prompt"] = json!(value);
                "routine_edit"
            }
            "reschedule" => {
                args["local_time"] = json!(value);
                "routine_edit"
            }
            "edit" => {
                args["time"] = json!(value);
                "routine_edit"
            }
            "cancel" => "routine_cancel",
            _ => return Err("不支持的定时操作".into()),
        };
        call(method, args).await
    }

    /// Claim the file atomically. A new click can arrive during the snapshot
    /// read and must not be removed when the first navigation completes.
    pub async fn notification_route(acknowledged: String) -> Result<String, String> {
        blocking(move || notification_route(&jelli::data_dir(), &acknowledged))
            .await.map_err(|e| e.to_string())?
    }
    /// Resolve a stored avatar ID under the local data directory.
    pub fn avatar_path(id: String) -> String {
        avatars::path(&jelli::data_dir(), &id)
    }
    /// Choose and prepare a local photo for cropping.
    pub async fn pick_avatar() -> Result<String, String> {
        require_desktop()?;
        use nsh_core::file_dialog::{FileFilter, OpenDialog};
        let dialog = OpenDialog::files()
            .filter(FileFilter::new("PNG, JPEG, WebP", ["png", "jpg", "jpeg", "webp"]));
        let Some(path) = pick_paths(dialog).await?.and_then(|p| p.into_iter().next()) else {
            return Ok(String::new());
        };
        blocking(move || avatars::prepare(&jelli::data_dir(), &path))
            .await.map_err(|e| e.to_string())?
    }
    /// Stage a square crop in source pixels.
    pub async fn crop_avatar(path: String, x: u32, y: u32, side: u32) -> Result<String, String> {
        blocking(move || avatars::crop(&jelli::data_dir(), path.as_ref(), x, y, side))
            .await.map_err(|e| e.to_string())?
    }
    /// Release a temporary preview after editing.
    pub async fn discard_avatar(path: String) -> Result<(), String> {
        blocking(move || avatars::discard(&jelli::data_dir(), path.as_ref()))
            .await.map_err(|e| e.to_string())?
    }
    /// Create an independent assistant without posting to a conversation.
    pub async fn create_assistant(name: String, mascot: String, tint: String, choice: AssistantEngine, photo: String) -> Result<String, String> {
        blocking(move || {
            let id = avatars::pending_id(&jelli::data_dir(), &photo)?;
            serde_json::from_value(request("create_assistant", json!({
                "name": name, "mascot": mascot, "tint": tint, "engine": choice.engine,
                "kernel": choice.kernel, "model": choice.override_model.then_some(choice.model),
                "provider": choice.provider, "avatarId": id
            }))?).map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())?
    }
    /// Save the assistant's identity without reconnecting the engine.
    pub async fn rename_agent(agent_id: String, name: String, mascot: String, tint: String, photo: Option<String>) -> Result<(), String> {
        blocking(move || {
            let mut args = json!({"agentId":agent_id, "name":name, "mascot":mascot, "tint":tint});
            if let Some(photo) = photo {
                args["avatarId"] = json!(avatars::pending_id(&jelli::data_dir(), &photo)?);
            }
            request("rename_agent", args).map(|_| ())
        }).await.map_err(|e| e.to_string())?
    }
    /// Transfer the workspace main role without changing the selected conversation.
    pub async fn set_main_agent(agent_id: String) -> Result<(), String> {
        call("set_main_agent", json!({"agent_id":agent_id, "request_id":Self::new_id()})).await
    }
    /// Remove an idle non-main agent while leaving workspace files on disk.
    pub async fn delete_agent(agent_id: String) -> Result<(), String> {
        call("delete_agent", json!({"agent_id":agent_id, "request_id":Self::new_id()})).await
    }
    /// Persist settings and reconnect the idle coordinator.
    pub async fn save_settings(agent_id: String, settings: Settings) -> Result<(), String> {
        let mut args = json!(settings);
        args["agentId"] = json!(agent_id);
        call("settings", args).await
    }
    /// Request interruption of the current native Codex turn.
    pub async fn stop_task(agent_id: String, id: String) -> Result<(), String> {
        call("task_stop", json!({"agentId":agent_id,"id":id})).await
    }
    /// Append a requirement revision to the same Codex thread.
    pub async fn continue_task(agent_id: String, id: String, goal: String) -> Result<(), String> {
        call("task_continue", json!({"agentId":agent_id,"id":id,"goal":goal})).await
    }
    /// Answer one live engine approval request.
    pub async fn approve(agent_id: String, id: String, accept: bool) -> Result<(), String> {
        call(
            "approval",
            json!({"agentId":agent_id,"id":id,"decision":if accept{"accept"}else{"decline"}}),
        )
        .await
    }
    /// Accept a Codex approval for this session only when offered by the engine.
    pub async fn approve_for_session(agent_id: String, id: String) -> Result<(), String> {
        call(
            "approval",
            json!({"agentId":agent_id,"id":id,"decision":"acceptForSession"}),
        )
        .await
    }
    /// Remove an explicitly saved preference.
    pub async fn remove_memory(agent_id: String, id: String) -> Result<(), String> {
        call("memory_delete", json!({"agentId":agent_id,"id":id})).await
    }
    /// Choose a project folder without changing it until settings are saved.
    pub async fn choose_workspace() -> Result<String, String> {
        require_desktop()?;
        let paths =
            pick_paths(nsh_core::file_dialog::OpenDialog::folders().button_label("选择项目"))
                .await?;
        Ok(paths
            .and_then(|p| p.first().cloned())
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default())
    }
    /// Choose a local ACP executable without launching it.
    pub async fn choose_executable() -> Result<String, String> {
        require_desktop()?;
        let paths = pick_paths(nsh_core::file_dialog::OpenDialog::files().button_label("选择程序")).await?;
        Ok(paths.and_then(|p| p.into_iter().next())
            .map(|p| p.to_string_lossy().into_owned()).unwrap_or_default())
    }
    /// Copy selected files into the private attachment store for an executor to read.
    pub async fn attach_files() -> Result<String, String> {
        require_desktop()?;
        let paths = pick_paths(
            nsh_core::file_dialog::OpenDialog::files()
                .multiple(true)
                .button_label("添加文件"),
        )
        .await?
        .unwrap_or_default();
        blocking(move || attachments::store(&jelli::data_dir(), paths, Vec::new()))
            .await.map_err(|e| e.to_string())?
    }
    /// Import local file URLs and encoded clipboard images into the attachment store.
    pub async fn attach_pasted_files(uris: Vec<String>, images: Vec<Vec<u8>>) -> Result<String, String> {
        blocking(move || {
            let paths = attachments::local_paths(uris)?;
            attachments::store(&jelli::data_dir(), paths, images)
        }).await.map_err(|e| e.to_string())?
    }
    /// Resolve attachment previews from a saved input draft.
    pub async fn attachment_preview(text: String) -> Result<String, String> {
        blocking(move || request("attachment_preview", json!({"text":text})).map(|v| v.to_string()))
            .await.map_err(|e| e.to_string())?
    }
    /// Open an existing local document using its system association.
    pub async fn open_local_link(target: String) -> Result<(), String> {
        require_desktop()?;
        blocking(move || {
            local_link::open_with(&target, |path| {
                #[cfg(windows)]
                { windows::open(path, false) }
                #[cfg(not(windows))]
                {
                    let status = std::process::Command::new("/usr/bin/open").arg(path).status().map_err(|e| e.to_string())?;
                    if !status.success() { return Err("无法打开文件，请检查默认应用".into()); }
                    Ok(())
                }
            })
        }).await.map_err(|e| e.to_string())?
    }
    /// Open a stored file or reveal it in the system file manager.
    pub async fn open_media(path: String, reveal: bool) -> Result<(), String> {
        require_desktop()?;
        blocking(move || {
            let path = stored_media(&path)?;
            #[cfg(windows)]
            { windows::open(&path, reveal) }
            #[cfg(not(windows))]
            {
                let mut command = std::process::Command::new("/usr/bin/open");
                if reveal { command.arg("-R"); }
                let status = command.arg(&path).status().map_err(|e| e.to_string())?;
                if !status.success() { return Err("无法打开文件".into()); }
                Ok(())
            }
        }).await.map_err(|e| e.to_string())?
    }
    /// Preview a stored attachment with the system viewer.
    pub async fn preview_media(path: String) -> Result<(), String> {
        require_desktop()?;
        blocking(move || {
            let file = stored_media(&path)?;
            #[cfg(windows)]
            { windows::open(&file, false) }
            #[cfg(not(windows))]
            {
                let status = std::process::Command::new("/usr/bin/qlmanage")
                    .arg("-p").arg(file).stdout(std::process::Stdio::null())
                    .status().map_err(|e| format!("无法启动快速查看：{e}"))?;
                if !status.success() { return Err("无法预览此文件".into()); }
                Ok(())
            }
        }).await.map_err(|e| e.to_string())?
    }
    /// Restore a draft from the private data directory.
    pub fn draft(key: String) -> String {
        DRAFTS.read(draft_path(&key))
    }
    /// Stage an edit for the next background flush. Reads see it immediately.
    pub fn save_draft(key: String, text: String) {
        DRAFTS.stage(draft_path(&key), text);
    }
    /// Persist pending edits without blocking the input handler.
    pub async fn flush_drafts() -> Result<(), String> {
        blocking(|| DRAFTS.flush()).await.map_err(|e| e.to_string())?
    }
    /// Drain pending edits before the window runtime is disposed.
    pub fn flush_drafts_sync() -> Result<(), String> {
        DRAFTS.flush()
    }
}
fn draft_path(key: &str) -> std::path::PathBuf {
    jelli::data_dir().join(format!("draft-{}.txt", safe_key(key)))
}
fn stored_media(path: &str) -> Result<std::path::PathBuf, String> {
    let path = std::path::Path::new(path).canonicalize().map_err(|_| "找不到此文件，可能已移走或删除")?;
    let root = jelli::data_dir().canonicalize().map_err(|e| e.to_string())?;
    if !path.is_file() || !(path.starts_with(root.join("presentations")) || path.starts_with(root.join("attachments"))) {
        return Err("文件不在附件存储中".into());
    }
    Ok(path)
}
fn record_launch() {
    diagnostics::start();
    diagnostics::record("launch", "desktop", 0);
}

fn ensure(mut command: std::process::Command) -> Result<(), String> {
    #[cfg(windows)]
    windows::configure_daemon(&mut command);
    let output = command.arg("ensure").output().map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}
fn notification_route(root: &std::path::Path, acknowledged: &str) -> Result<String, String> {
    use std::fs;
    let pending = root.join("notification-route.pending");
    if !acknowledged.is_empty() {
        if fs::read_to_string(&pending).as_deref().ok() == Some(acknowledged) {
            fs::remove_file(pending).map_err(|e| e.to_string())?;
        }
        return Ok(String::new());
    }
    // A newer click supersedes a pending destination that never became available.
    if let Err(error) = fs::rename(root.join("notification-route.json"), &pending)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        return Err(error.to_string());
    }
    match fs::read_to_string(pending) {
        Ok(data) => Ok(data),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(error.to_string()),
    }
}

fn safe_key(key: &str) -> String {
    key.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(64)
        .collect()
}
static ISOLATED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

fn require_desktop() -> Result<(), String> {
    if ISOLATED.get() == Some(&true) {
        return Err("隔离测试禁止打开系统窗口或外部应用".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn isolated_launch() -> bool {
    use desktop_policy::Launch;
    use std::env;
    let executable = env::current_exe().expect("cannot identify native host");
    let agent = ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CLAUDECODE"]
        .iter().any(|key| env::var_os(key).is_some())
        || env::var("JELLI_AUTOMATION").as_deref() == Ok("1");
    match desktop_policy::launch(
        executable.file_name().and_then(|s| s.to_str()).unwrap_or_default(),
        env::args().skip(1), agent, |index, name| {
            let Some(mtm) = objc2::MainThreadMarker::new() else { return false };
            let screens = objc2_app_kit::NSScreen::screens(mtm);
            index < screens.count() && screens.objectAtIndex(index).localizedName().to_string() == name
        },
    ) {
        Launch::Interactive => false,
        Launch::Isolated => true,
        Launch::Block => {
            eprintln!("Jelli: 拒绝在用户桌面启动测试。请使用 --headless 或独立虚拟屏。");
            std::process::exit(2);
        }
    }
}

#[native_module("jelli/native")]
fn native(registry: &mut Registry) {
    #[cfg(target_os = "macos")]
    ISOLATED.get_or_init(isolated_launch);
    #[cfg(windows)]
    ISOLATED.get_or_init(|| std::env::var("JELLI_AUTOMATION").as_deref() == Ok("1")
        || std::env::args_os().any(|arg| arg == "--headless"));
    registry.module::<Jelli>();
}

mod attachments;
mod avatars;
#[cfg(target_os = "macos")]
mod genui;
#[native_components(macos)]
fn components(components: &nsh_platform_macos::Components) {
    genui::register(components);
}

#[test]
fn a_new_notification_survives_acknowledging_the_previous_click() {
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&root).unwrap();
    let file = root.join("notification-route.json");
    std::fs::write(&file, "first").unwrap();
    assert_eq!(notification_route(&root, "").unwrap(), "first");
    assert_eq!(notification_route(&root, "").unwrap(), "first");
    std::fs::write(&file, "second").unwrap();
    notification_route(&root, "first").unwrap();
    assert_eq!(notification_route(&root, "").unwrap(), "second");
    notification_route(&root, "second").unwrap();
    assert_eq!(notification_route(&root, "").unwrap(), "");
    std::fs::remove_dir(root).unwrap();
}
