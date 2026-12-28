mod acp;
mod native;
mod metadata;
pub(crate) mod probe;
pub mod prompt;
pub mod tools;
use crate::{id, required, text};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    env, fs,
    io::{self, BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::{Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn items(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}
fn emit(v: Value) {
    println!("{v}")
}
use crate::platform::ManagedChild as Child;
#[cfg(windows)]
pub(super) use crate::platform::windows::executable;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
#[cfg(unix)]
pub(super) fn executable(binary: &str) -> Option<PathBuf> {
    let valid = |p: &Path| {
        p.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    };
    if binary.contains('/') {
        return valid(Path::new(binary)).then(|| binary.into());
    }
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .map(|p| p.join(binary))
        .find(|p| valid(p))
}
fn presets() -> Value {
    serde_json::from_str(include_str!("presets.json")).unwrap()
}
fn command(k: &str, s: &Value) -> Result<Vec<String>> {
    if k == "custom" {
        let mut a = vec![required(s, "acp_command")?];
        a.extend(serde_json::from_value::<Vec<String>>(
            s["acp_args"].clone(),
        )?);
        return Ok(a);
    }
    if matches!(k, "codex" | "pi") {
        return Ok(vec![required(s, &format!("{k}_path"))?]);
    }
    let all = presets();
    let row = items(&all).find(|p| p["kernel"] == k).ok_or("未知的内核")?;
    let mut argv: Vec<String> = serde_json::from_value(row["argv"].clone())?;
    if let Ok(path) = jelli::env_var(&format!("JELLI_{}", k.to_uppercase()))
        && !path.is_empty()
    {
        argv[0] = path
    } else if executable(&argv[0]).is_none() {
        if k == "kiro" && executable("kiro").is_some() {
            argv[0] = "kiro".into()
        }
        if k == "antigravity"
            && let Some(p) = ["agy_acp_server", "agy_acp_server.par"]
                .into_iter()
                .find(|p| executable(p).is_some())
        {
            argv = vec![p.into()]
        }
    }
    Ok(argv)
}

// Only the bridge receives RPC credentials. Strip legacy names too.
fn clear_adapter_env(cmd: &mut Command) {
    for (key, _) in env::vars_os() {
        #[cfg(windows)]
        let upper = key.to_ascii_uppercase();
        #[cfg(windows)]
        let bytes = upper.as_encoded_bytes();
        #[cfg(unix)]
        let bytes = key.as_encoded_bytes();
        if bytes.starts_with(b"JELLI_")
            || bytes.starts_with(b"PERSONAL_")
            || bytes.starts_with(b"TIDEPOOL_")
        {
            cmd.env_remove(key);
        }
    }
}

enum Event {
    Parent(Value),
    Packet(Value),
    Lost,
    Tool(Value),
}
struct ApprovalReplies {
    once: Option<Value>,
    options: Vec<&'static str>,
    deny: Value,
    session: Option<Value>,
}

impl ApprovalReplies {
    fn resolve(self, response: &Value) -> Value {
        if response["confirmed"] != true || response["cancelled"] == true {
            return self.deny;
        }
        if response["forSession"] == true {
            return self.session.unwrap_or(self.deny);
        }
        self.once.unwrap_or(self.deny)
    }
}

// The daemon exits without running thread destructors. Keep ownership of each
// unreaped child here from spawn through cleanup, including during handshakes.
// None closes admission permanently before the daemon exits.
static PEERS: Mutex<Option<BTreeMap<u32, Child>>> = Mutex::new(Some(BTreeMap::new()));

struct PeerProcess {
    id: u32,
    stdin: Option<ChildStdin>,
}

fn terminate_peer(mut child: Child) {
    crate::platform::terminate(&mut child);
}

pub(crate) fn shutdown_peers() {
    let mut registry = PEERS.lock().unwrap();
    if let Some(children) = registry.take() {
        for child in children.into_values() {
            terminate_peer(child);
        }
    }
}

impl Drop for PeerProcess {
    fn drop(&mut self) {
        let mut peers = PEERS.lock().unwrap();
        if let Some(child) = peers.as_mut().and_then(|peers| peers.remove(&self.id)) {
            terminate_peer(child);
        }
    }
}

struct Peer {
    child: PeerProcess,
    events: mpsc::Receiver<Event>,
    tx: mpsc::Sender<Event>,
    deadline: Option<Instant>,
    lost: bool,
    prompt_sent: bool,
    cancelled: bool,
    body: String,
    last_message: String,
    completed: std::collections::HashSet<String>,
    approvals: HashMap<String, ApprovalReplies>,
}
impl Peer {
    fn start(
        argv: &[String],
        probe: Option<Instant>,
        setup: impl FnOnce(&mut Command) -> Result<()>,
    ) -> Result<Self> {
        let mut cmd = crate::platform::command(&argv[0])?;
        cmd.args(&argv[1..])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        clear_adapter_env(&mut cmd);
        cmd.env("JELLI_ENGINE", "1").env("TIDEPOOL_ENGINE", "1");
        if probe.is_some() {
            cmd.stderr(Stdio::null());
        }
        setup(&mut cmd)?;
        let (child, output) = {
            let mut registry = PEERS.lock().unwrap();
            let peers = registry.as_mut().ok_or("后台正在退出")?;
            let mut child = crate::platform::spawn(&mut cmd)?;
            let output = child.stdout.take().unwrap();
            let process = PeerProcess { id: child.id(), stdin: child.stdin.take() };
            peers.insert(process.id, child);
            (process, output)
        };
        let (tx, events) = mpsc::channel();
        let sender = tx.clone();
        thread::Builder::new().spawn(move || {
            for packet in
                serde_json::Deserializer::from_reader(BufReader::new(output)).into_iter::<Value>()
            {
                let Ok(packet) = packet else { break };
                if sender.send(Event::Packet(packet)).is_err() {
                    return;
                }
            }
            let _ = sender.send(Event::Lost);
        })?;
        if probe.is_none() {
            let sender = tx.clone();
            thread::Builder::new().spawn(move || {
                for line in io::stdin().lines().map_while(std::result::Result::ok) {
                    let Ok(msg) = serde_json::from_str(&line) else {
                        break;
                    };
                    if sender.send(Event::Parent(msg)).is_err() {
                        return;
                    }
                }
                let _ = sender.send(Event::Lost);
            })?;
        }
        Ok(Self {
            child,
            events,
            tx,
            deadline: probe,
            lost: false,
            prompt_sent: false,
            cancelled: false,
            body: String::new(),
            last_message: String::new(),
            completed: Default::default(),
            approvals: HashMap::new(),
        })
    }
    fn send(&mut self, v: Value) -> Result<()> {
        if let Err(e) = writeln!(self.child.stdin.as_mut().unwrap(), "{v}") {
            self.lost = true;
            return Err(e.into());
        }
        Ok(())
    }
    fn prompt(&mut self, request: Value) -> Result<()> {
        self.prompt_sent = true;
        self.deadline = None;
        self.send(request)
    }
    fn receive(&mut self) -> Result<Option<Value>> {
        self.receive_with(|_, _| Ok(()))
    }
    fn receive_with(&mut self, mut steer: impl FnMut(&mut Self, &Value) -> Result<()>) -> Result<Option<Value>> {
        loop {
            let event = match self.deadline {
                Some(d) => {
                    let timeout = "本地 Agent 连接超时，请检查它能否在终端启动后重试";
                    let left = d.checked_duration_since(Instant::now()).ok_or(timeout)?;
                    self.events.recv_timeout(left).map_err(|_| timeout)?
                }
                None => self.events.recv()?,
            };
            match event {
                Event::Packet(v) => return Ok(Some(v)),
                Event::Lost => {
                    self.lost = true;
                    return Err("内核连接中断，请检查启动参数和登录状态".into());
                }
                Event::Tool(v) => self.send(v)?,
                Event::Parent(v) => match field(&v, "type") {
                    "steer" if !self.cancelled => steer(self, &v)?,
                    "abort" => {
                        self.cancelled = true;
                        return Ok(None);
                    }
                    "extension_ui_response" => {
                        if let Some(replies) = self.approvals.remove(field(&v, "id")) {
                            self.send(if self.cancelled {
                                replies.deny
                            } else {
                                replies.resolve(&v)
                            })?;
                        }
                    }
                    _ => {}
                },
            }
        }
    }
    fn approve(&mut self, title: &str, detail: &Value, yes: Value, no: Value) {
        self.request_approval(
            title,
            detail,
            ApprovalReplies {
                once: Some(yes),
                options: Vec::new(),
                deny: no,
                session: None,
            },
        );
    }
    fn request_approval(&mut self, title: &str, detail: &Value, replies: ApprovalReplies) {
        let key = id();
        emit(json!({
            "type":"extension_ui_request","id":key,"method":"confirm","title":title,
            "message":format!("{title}\n{detail}"), "options":replies.options
        }));
        self.approvals.insert(key, replies);
    }
    fn complete(&mut self, key: &str, value: &str) {
        let buffered = std::mem::take(&mut self.body);
        let content = if value.is_empty() { &buffered } else { value };
        if content.is_empty() || (!key.is_empty() && !self.completed.insert(key.into())) {
            return;
        }
        self.last_message = content.to_owned();
        emit(json!({"type":"message_end","message":{"role":"assistant","content":content,"id":key}}));
    }
    fn delta(&mut self, delta: &str) {
        self.body.push_str(delta);
        emit(
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":delta}}),
        );
    }
}
fn usage(raw: &Value, scope: &str) {
    if raw.is_object() {
        emit(
            json!({"type":"usage_report","usage":{"scope":scope,"input":raw["inputTokens"],"output":raw["outputTokens"],"totalTokens":raw["totalTokens"]}}),
        )
    }
}
fn permission(mode: &str, detail: &str) {
    emit(json!({"type":"permission_mode","mode":mode,"detail":detail}))
}

struct Turn {
    require_resume: bool,
    kernel: String,
    mode: String,
    binding: String,
    path: PathBuf,
    state: Value,
    argv: Vec<String>,
}
impl Turn {
    fn save(&mut self, session: &str, mut data: Value) -> Result<()> {
        data["session"] = json!(session);
        let mut temp = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())?;
        serde_json::to_writer(&mut temp, &data)?;
        temp.persist(&self.path)?;
        if self.state["session"] != session {
            let reason = if self.state["session"].is_null() {
                "initial_binding"
            } else if self.kernel == "codex" && self.state["tool_schema"] != data["tool_schema"] {
                "tool_schema_changed"
            } else {
                "adapter_rebound"
            };
            emit(json!({"type":"session_binding","reason":reason,
                "previous":self.state["session"],"current":session}));
        }
        self.state = data;
        Ok(())
    }
    fn run(&mut self, message: &str) -> Result<()> {
        let context = match jelli::env_var("JELLI_CHANNEL_PROMPT") {
            Ok(prompt) => json!({"system_prompt":prompt}),
            Err(_) => tools::call("context", json!({}))?,
        };
        let system = context["system_prompt"]
            .as_str()
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| prompt::render(&context));
        // Codex uses dynamic tools over stdio. Only MCP adapters need a listener.
        let bridge = if self.kernel == "codex" { None } else { Some(tools::bridge()?) };
        let address = || bridge.as_ref().expect("MCP adapter").path().join(tools::socket_name());
        let mut argv = self.argv.clone();
        // Claude opens the prompt after launch. Drop the directory after the peer, even on errors.
        let _claude_prompt;
        match self.kernel.as_str() {
            "codex" => argv.push("app-server".into()),
            "claude" => {
                let (args, prompt) = self.claude_args(&address(), &system)?;
                _claude_prompt = prompt;
                argv.extend(args);
            }
            "grok" => {
                argv.splice(
                    1..1,
                    [
                        "--permission-mode".into(),
                        self.native_mode(["default", "auto", "bypassPermissions"])
                            .into(),
                    ],
                );
            }
            "antigravity" if self.mode == "full" && argv.iter().any(|a| a == "acp") => {
                argv.push("--dangerously-skip-permissions".into())
            }
            _ => {}
        }
        let mut peer = Peer::start(&argv, None, |cmd| self.acp_env(cmd))?;
        let result = match self.kernel.as_str() {
            "codex" => self.codex(&mut peer, message, &system),
            "claude" => self.claude(&mut peer, message),
            _ => self.acp(&mut peer, message, system, &context, &address()),
        };
        if peer.lost && peer.prompt_sent {
            return result;
        }
        let error = match result {
            Ok(()) => String::new(),
            Err(e) if e.to_string().is_empty() => "内核请求失败".into(),
            Err(e) => e.to_string(),
        };
        if peer.cancelled && !error.is_empty() && peer.prompt_sent {
            return Err(error.into());
        }
        let unsent = !peer.prompt_sent && !error.is_empty();
        let aborted = peer.cancelled;
        let body = std::mem::take(&mut peer.body);
        drop(peer);
        emit(
            json!({"type":"message_end","message":{"role":"assistant","content":body,"errorMessage":error}}),
        );
        emit(json!({"type":"agent_settled","aborted":aborted,"unsent":unsent}));
        Ok(())
    }
    fn native_mode<'a>(&self, modes: [&'a str; 3]) -> &'a str {
        modes[match self.mode.as_str() {
            "ask" => 0,
            "auto" => 1,
            "full" => 2,
            _ => unreachable!(),
        }]
    }
}
pub fn run() -> Result<()> {
    let kernel = jelli::env_var("JELLI_KERNEL")?;
    let mode = jelli::env_var("JELLI_PERMISSION_MODE")?;
    if !matches!(mode.as_str(), "ask" | "auto" | "full") {
        return Err("未知的对话权限".into());
    }
    let argv = command(
        &kernel,
        &json!({"codex_path":jelli::env_var("JELLI_CODEX").ok(),"acp_command":jelli::env_var("JELLI_ACP_COMMAND").ok(),"acp_args":serde_json::from_str::<Value>(&jelli::env_var("JELLI_ACP_ARGS")?)?}),
    )?;
    let binding = uuid::Uuid::parse_str(&jelli::env_var("JELLI_AGENT_SESSION")?)?.to_string();
    let path = PathBuf::from(jelli::env_os("JELLI_AGENT_DIR").ok_or("缺少内核目录")?)
        .join(format!("{kernel}-{binding}.json"));
    let state = if path.exists() {
        serde_json::from_slice(&fs::read(&path)?)?
    } else {
        Value::Null
    };
    loop {
        let mut line = String::new();
        if io::stdin().read_line(&mut line)? == 0 {
            break;
        }
        let v: Value = serde_json::from_str(&line)?;
        match field(&v, "type") {
            "get_state" => {
                let found = executable(&argv[0]).is_some();
                emit(
                    json!({"type":"response","command":"get_state","id":v["id"],"success":found,"error":if found{String::new()}else{format!("找不到 {kernel} 程序 {}",argv[0])},"data":{"model":{"provider":kernel,"id":"CLI 默认"}}}),
                );
                if !found {
                    return Ok(());
                }
            }
            "prompt" => {
                emit(json!({"type":"response","command":"prompt","id":v["id"],"success":true}));
                emit(json!({"type":"message_start","message":{"role":"assistant"}}));
                let message = text(&v, "message");
                return Turn {
                    require_resume: v["requireResume"] == true,
                    kernel,
                    mode,
                    binding,
                    path,
                    state,
                    argv,
                }
                .run(&message);
            }
            "abort" => {
                emit(json!({"type":"agent_settled","aborted":true}));
                break;
            }
            _ => {}
        }
    }
    Ok(())
}
pub fn check(action: &str) -> Result<()> {
    probe::run(action)
}
