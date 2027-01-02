pub mod avatar;
#[cfg(feature = "native")]
use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    time::Duration,
};

/// Publish a completed file without deleting the old version first.
pub fn replace_file(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    // Indexers and antivirus can briefly hold a Windows file without delete sharing.
    // Retry the same rename. Never remove the destination to force replacement.
    #[cfg(windows)]
    for delay in [5, 10, 20, 40, 80] {
        match fs::rename(from, to) {
            Err(e) if matches!(e.raw_os_error(), Some(5 | 32)) =>
                std::thread::sleep(std::time::Duration::from_millis(delay)),
            result => return result,
        }
    }
    fs::rename(from, to)
}

#[derive(PartialEq, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct Presentation {
    pub id: String,
    pub kind: String,
    pub version: u32,
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub session: String,
    pub data: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct SearchHit {
    pub kind: String,
    pub agent_id: String,
    pub id: String,
    pub title: String,
    pub context: String,
}
#[derive(PartialEq, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct MessageRevision {
    pub text: String,
    pub edited_at: String,
    #[serde(default)]
    pub reason: String,
}
#[derive(PartialEq, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct Message {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub exchange_from: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub exchange_to: String,
    // Legacy agent records were generated task notices.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub agent_prose: bool,
    // Old blank links are indistinguishable from completed event triggers.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub agent_created: bool,
    #[serde(default)]
    pub status_detail: String,
    #[serde(default)]
    pub content: Vec<Presentation>,
    #[serde(default)]
    pub related_agent_id: String,
    #[serde(default)]
    pub related_task_id: String,
    #[serde(default)]
    pub edited_at: String,
    #[serde(default)]
    pub edit_history: Vec<MessageRevision>,
    pub id: String,
    pub role: String,
    pub text: String,
    pub reply_to: String,
    pub status: String,
    pub at: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
#[serde(default)]
pub struct Routine {
    pub version: u32,
    #[serde(rename="action", skip_serializing)]
    pub legacy_action: String,
    pub mode: String,
    pub original_request: String,
    pub source_id: String,
    pub target_id: String,
    pub last_result: String,
    pub state: String,
    pub next_at: String,
    pub notification: String,
    pub agent_id: String,
    pub agent_name: String,
    pub history: Vec<String>,
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub frequency: String,
    pub time: String,
    pub weekdays: Vec<u32>,
    pub timezone: String,
    pub enabled: bool,
}
#[derive(PartialEq, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct Task {
    #[serde(default)]
    pub permission_ceiling: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub handoff: bool,
    #[serde(default)]
    pub original_goal: String,
    #[serde(default)]
    pub event_chain_depth: u32,
    pub requester_id: String,
    pub assignee_id: String,
    pub parent_id: String,
    pub id: String,
    pub title: String,
    pub goal: String,
    pub cwd: String,
    pub status: String,
    pub session: String,
    pub turn: String,
    pub revision: u32,
    pub result: String,
    pub trace: String,
    pub review: String,
    pub error: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct TaskDetail {
    pub task: Task,
    pub messages: Vec<Message>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct Approval {
    pub id: String,
    pub task_id: String,
    pub method: String,
    pub detail: String,
    pub status: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub answer: String,
    #[serde(default)]
    pub answered_by: String,
    #[serde(default)]
    pub task_revision: u32,
    #[serde(default)]
    pub event_chain_depth: u32,
}
impl Approval {
    pub fn allows_once(&self) -> bool {
        self.method != "confirm"
            || self.options.is_empty()
            || self.options.iter().any(|v| v == "accept")
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct Memory {
    pub id: String,
    pub text: String,
    pub source: String,
}
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct Settings {
    pub kernel: String,
    pub duty: String,
    pub name: String,
    pub workspace: String,
    #[serde(default)]
    pub acp_command: String,
    #[serde(default)]
    pub acp_name: String,
    #[serde(default)]
    pub acp_args: Vec<String>,
    #[serde(default)]
    pub acp_model: String,
    pub pi_path: String,
    pub codex_path: String,
    #[serde(default)]
    pub codex_model: String,
    #[serde(default)]
    pub thinking_effort: String,
    pub provider: String,
    pub model: String,
}
#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct AgentSkill {
    pub name: String,
    pub description: String,
    pub reference: String,
}
#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct EngineModel {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub efforts: Vec<String>,
}
fn default_enabled() -> bool {
    true
}
impl Settings {
    pub fn validate_acp(&self) -> Result<(), String> {
        if self.kernel == "custom"
            && (self.acp_name.trim().is_empty() || self.acp_command.trim().is_empty())
        {
            return Err("请填写自定义 ACP 的名称和可执行文件".into());
        }
        Ok(())
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct EngineMetadata {
    pub version: String,
    pub account: String,
    pub plan: String,
    pub auth: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct LocalEngine {
    pub id: String,
    pub kernel: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub model: String,
    pub detected: bool,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    pub path: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct UsageRow {
    pub scope: String,
    pub at: String,
    pub engine: String,
    pub input: String,
    pub output: String,
    pub total: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct Agent {
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub mascot: String,
    #[serde(default)]
    pub avatar_id: String,
    #[serde(default)]
    pub tint: String,
    #[serde(default)]
    pub last_message: String,
    #[serde(default)]
    pub last_incoming_id: String,
    pub id: String,
    pub name: String,
    pub duty: String,
    pub kernel: String,
    pub status: String,
    pub activity: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct ModelAgent {
    pub id: String,
    pub name: String,
    pub duty: String,
    pub kernel: String,
}
impl From<&Agent> for ModelAgent {
    fn from(a: &Agent) -> Self {
        Self {
            id: a.id.clone(),
            name: a.name.clone(),
            duty: a.duty.clone(),
            kernel: a.kernel.clone(),
        }
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct ModelTask {
    pub id: String,
    #[serde(default)]
    pub parent_id: String,
    pub requester_id: String,
    pub assignee_id: String,
    pub title: String,
    pub goal: String,
    pub status: String,
    pub turn: String,
    pub revision: u32,
    pub result: String,
    pub review: String,
    pub error: String,
}
impl From<&Task> for ModelTask {
    fn from(t: &Task) -> Self {
        Self {
            id: t.id.clone(),
            parent_id: t.parent_id.clone(),
            requester_id: t.requester_id.clone(),
            assignee_id: t.assignee_id.clone(),
            title: t.title.clone(),
            goal: t.goal.clone(),
            status: t.status.clone(),
            turn: t.turn.clone(),
            revision: t.revision,
            result: t.result.clone(),
            review: t.review.clone(),
            error: t.error.clone(),
        }
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct ModelMessage {
    pub role: String,
    pub text: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct ModelDocuments {
    pub profile: String,
    pub memory: String,
    pub memory_revision: Option<String>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct ModelContext {
    pub agent_documents: ModelDocuments,
    pub agent_id: String,
    pub name: String,
    pub kernel: String,
    pub workspace: String,
    pub recent_messages: Vec<ModelMessage>,
    pub agents: Vec<ModelAgent>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct AttentionItem {
    pub kind: String,
    pub agent_id: String,
    pub id: String,
    pub task_id: String,
    pub title: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct Snapshot {
    #[serde(default)]
    pub default_agent_permission: String,
    #[serde(default)]
    pub channel_pending: u32,
    #[serde(default)]
    pub channel_enabled: bool,
    #[serde(default)]
    pub telegram_enabled: bool,
    #[serde(default)]
    pub attention: Vec<AttentionItem>,
    #[serde(default)]
    pub running_session_count: u32,
    #[serde(default)]
    pub approval_session_count: u32,
    #[serde(default)]
    pub queued_session_count: u32,
    pub permission_mode: String,
    pub effective_permission_mode: String,
    pub permission_detail: String,
    pub setup: String,
    pub agents: Vec<Agent>,
    pub main_agent_id: String,
    #[serde(default)]
    pub roster_id: String,
    pub selected_agent_id: String,
    pub sequence: u32,
    pub main_status: String,
    pub activity: String,
    pub error: String,
    pub pi_session: String,
    pub messages: Vec<Message>,
    #[serde(default)]
    pub received_files: Vec<Message>,
    pub tasks: Vec<Task>,
    #[serde(default)]
    pub routines: Vec<Routine>,
    pub approvals: Vec<Approval>,
    pub memories: Vec<Memory>,
    pub settings: Settings,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Endpoint {
    pub address: String,
    pub token: String,
}
// A desktop promising permission parity must not talk to an ask-only Telegram daemon.
pub const DAEMON_PROTOCOL: u64 = 28;

#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct ThreadPage {
    pub start: u32,
    pub messages: Vec<Message>,
}

#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "native", derive(JsObject))]
pub struct DesktopPage {
    pub snapshot: Snapshot,
    pub start: u32,
    pub end: u32,
    pub epoch: u32,
    pub local_count: u32,
    pub mode: String,
    pub context: Vec<Message>,
    pub reuse_context: bool,
    pub reuse_exchanges: bool,
}

pub fn compatible_daemon(snapshot: &serde_json::Value) -> bool {
    snapshot["daemon_protocol"].as_u64().is_some_and(|version| version >= DAEMON_PROTOCOL)
        && snapshot["supports_writer_probe"] == true
        && snapshot["attention"].is_array()
        && snapshot["received_files"].is_array()
        && snapshot["routines"].is_array()
        && snapshot["supports_dynamic_dispatch"] == true
        && ["running_session_count", "queued_session_count", "approval_session_count"]
            .iter()
            .all(|key| snapshot[*key].is_u64())
        && snapshot["supports_task_detail"] == true
}

#[test]
fn a_daemon_with_the_same_protocol_must_supply_session_counts() {
    let mut snapshot = serde_json::json!({"daemon_protocol": DAEMON_PROTOCOL, "attention": [], "received_files": [], "routines": []});
    snapshot["supports_writer_probe"] = true.into();
    assert!(!compatible_daemon(&snapshot));
    snapshot["running_session_count"] = 0.into();
    snapshot["supports_dynamic_dispatch"] = true.into();
    snapshot["queued_session_count"] = 0.into();
    snapshot["approval_session_count"] = 0.into();
    assert!(!compatible_daemon(&snapshot));
    snapshot["daemon_protocol"] = (DAEMON_PROTOCOL + 1).into();
    assert!(!compatible_daemon(&snapshot));
    snapshot["supports_task_detail"] = true.into();
    assert!(compatible_daemon(&snapshot));
    snapshot["daemon_protocol"] = DAEMON_PROTOCOL.into();
    assert!(compatible_daemon(&snapshot));
    snapshot["daemon_protocol"] = (DAEMON_PROTOCOL - 1).into();
    assert!(!compatible_daemon(&snapshot));
    // A newer protocol can still predate single-attempt, thread-scoped recovery.
    snapshot["daemon_protocol"] = (DAEMON_PROTOCOL + 1).into();
    assert!(compatible_daemon(&snapshot));
    snapshot.as_object_mut().unwrap().remove("supports_writer_probe");
    assert!(!compatible_daemon(&snapshot));
}

mod compatibility;
pub use compatibility::{data_dir, database_path, env_os, env_var, is_database_file};

pub fn request(method: &str, args: serde_json::Value) -> Result<serde_json::Value, String> {
    observed_request(method, args, |_, _| {})
}

/// Report transport milestones without exposing request or response data.
/// All durations are cumulative from the client start except daemon work.
pub fn observed_request(
    method: &str, args: serde_json::Value, observe: impl FnMut(&'static str, u64),
) -> Result<serde_json::Value, String> {
    let start = std::time::Instant::now();
    let endpoint: Endpoint = serde_json::from_slice(
        &fs::read(data_dir().join("endpoint.json"))
            .map_err(|_| if cfg!(windows) {
                "后台尚未启动，请打开 Jelli.exe 或使用 python scripts/windows.py run".to_string()
            } else {
                "后台尚未启动，请使用 scripts/dev run".to_string()
            })?,
    )
    .map_err(|e| e.to_string())?;
    exchange_rpc(&endpoint, method, args, timeout_for(method), start, observe)
}
pub fn call(
    endpoint: &Endpoint,
    method: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    call_with_timeout(endpoint, method, args, timeout_for(method))
}

fn timeout_for(method: &str) -> Duration {
    // Codex probes can take 25 seconds, including while validating a new assistant.
    let seconds = match method {
        // Disconnect waits for an in-flight Telegram upload (up to 45 seconds).
        "telegram_connect" | "telegram_disconnect" => 60,
        // Disabling also drains incoming file transfers and configuration.
        "telegram_set_enabled" => 180,
        "telegram_pair" => 30,
        "create_assistant" | "diagnose_local_engine" | "connect_agent" | "engine_models" | "switch_engine" | "recover_session" => 30,
        _ => 10,
    };
    Duration::from_secs(seconds)
}
pub fn call_with_timeout(endpoint: &Endpoint, method: &str, args: serde_json::Value, timeout: Duration) -> Result<serde_json::Value,String> {
    exchange_rpc(endpoint, method, args, timeout, std::time::Instant::now(), |_, _| {})
}

fn exchange_rpc(
    endpoint: &Endpoint, method: &str, args: serde_json::Value, timeout: Duration,
    start: std::time::Instant, mut observe: impl FnMut(&'static str, u64),
) -> Result<serde_json::Value, String> {
    let elapsed = || start.elapsed().as_millis() as u64;
    observe("connect", elapsed());
    let mut socket = TcpStream::connect_timeout(
        &endpoint.address.parse().map_err(|_| "无效的后台地址")?,
        Duration::from_secs(2),
    )
    .map_err(|e| e.to_string())?;
    observe("connected", elapsed());
    socket
        .set_read_timeout(Some(timeout))
        .map_err(|e| e.to_string())?;
    let body = serde_json::to_string(&serde_json::json!({"method":method,"args":args}))
        .map_err(|e| e.to_string())?;
    write!(socket,"POST /rpc HTTP/1.0\r\nHost: {}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",endpoint.address,endpoint.token,body.len(),body).map_err(|e| e.to_string())?;
    observe("sent", elapsed());
    let mut response = String::new();
    socket
        .read_to_string(&mut response)
        .map_err(|e| e.to_string())?;
    observe("received", elapsed());
    let (headers, json) = response.split_once("\r\n\r\n").ok_or("无效的后台响应")?;
    if let Some(ms) = headers.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        if name.eq_ignore_ascii_case("X-Jelli-Handler-Ms") { value.trim().parse().ok() } else { None }
    }) {
        observe("daemon", ms);
    }
    let mut value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    if let Some(error) = value.get("error") {
        return Err(error.as_str().unwrap_or("后台请求失败").to_string());
    }
    Ok(value.get_mut("result").map(serde_json::Value::take).unwrap_or_default())
}

#[test]
fn rpc_progress_distinguishes_daemon_time_and_supports_old_daemons() {
    for timed in [true, false] {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let endpoint = Endpoint { address: server.server_addr().to_string(), token: "test".into() };
        let worker = std::thread::spawn(move || {
            let req = server.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
            let mut response = tiny_http::Response::from_string(r#"{"result":42}"#);
            if timed {
                response.add_header(tiny_http::Header::from_bytes("X-Jelli-Handler-Ms", "37").unwrap());
            }
            req.respond(response).unwrap();
        });
        let mut stages = vec![];
        let value = exchange_rpc(&endpoint, "status", serde_json::json!({}), Duration::from_secs(2),
            std::time::Instant::now(), |stage, ms| stages.push((stage, ms))).unwrap();
        worker.join().unwrap();
        assert_eq!(value, 42);
        if timed { assert_eq!(stages.pop(), Some(("daemon", 37))); }
        assert_eq!(stages.iter().map(|v| v.0).collect::<Vec<_>>(), ["connect", "connected", "sent", "received"]);
    }
}
