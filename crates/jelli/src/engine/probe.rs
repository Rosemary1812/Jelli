use super::*;
fn inventory(s: &Value, profiles: &Value, discover: bool) -> Result<Value> {
    let mut rows = vec![];
    for row in items(&presets()) {
        let k = field(row, "kernel");
        let argv = command(k, s)?;
        rows.push(json!({"id":k,"kernel":k,"name":row["name"],"command":argv[0],"args":argv[1..],"model":""}));
    }
    for mut p in items(profiles).cloned() {
        p["kernel"] = json!("custom");
        rows.push(p)
    }
    for row in &mut rows {
        let path = executable(field(row, "command"));
        row["detected"] = json!(path.is_some());
        row["path"] = json!(path.unwrap_or_default());
    }
    if discover {
        return Ok(Value::Array(
            rows.into_iter()
                .filter(|r| r["detected"] == true)
                .map(|r| r["kernel"].clone())
                .collect(),
        ));
    }
    Ok(Value::Array(rows))
}
/// Ask the same local Codex app-server and cwd as a chat turn. No thread or turn is opened,
/// and no file path returned by the engine is opened by the daemon or exposed to the UI.
/// Pi runs with --no-skills; other adapters do not expose a verified skills-only catalog.
pub(crate) fn agent_skills(settings: &jelli::Settings) -> Result<Value> {
    if settings.kernel != "codex" { return Ok(json!([])); }
    let cwd = dunce::canonicalize(&settings.workspace)?;
    let argv = probe_argv(&json!(settings))?;
    let mut peer = Peer::start(&argv, Some(Instant::now() + Duration::from_secs(8)), |cmd| {
        cmd.current_dir(&cwd);
        Ok(())
    })?;
    peer.codex_init()?;
    let list = peer.result(json!({"id":"skills","method":"skills/list","params":{"cwds":[cwd]}}))?;
    let mut by_name = std::collections::BTreeMap::new();
    for group in items(&list["data"]).filter(|g| g["cwd"].as_str().map(Path::new) == Some(cwd.as_path())) {
        for skill in items(&group["skills"]).filter(|s| s["enabled"] == true) {
            let name = field(skill, "name");
            if name.is_empty() || !name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')) { continue; }
            // A plain $name cannot distinguish two enabled skills with the same name.
            by_name.entry(name).and_modify(|row| *row = None).or_insert_with(|| Some(json!({
                "name":name,"description":field(skill,"description"),"reference":format!("${name}")
            })));
        }
    }
    Ok(Value::Array(by_name.into_values().flatten().collect()))
}

fn model(id: &str, label: &str, provider: &str, efforts: Value) -> Value {
    json!({"id":id,"label":if label.is_empty(){id}else{label},"provider":provider,"efforts":efforts})
}
impl Peer {
    pub(super) fn response(&mut self, request: Value) -> Result<Value> {
        self.send(request.clone())?;
        loop {
            let v = self.receive()?.ok_or("已停止连接")?;
            if v.get("method").is_none() && v["id"] == request["id"] {
                return Ok(v);
            }
        }
    }
    fn result(&mut self, request: Value) -> Result<Value> {
        let v = self.response(request)?;
        if let Some(e) = v.get("error") {
            return Err(text(e, "message").into());
        }
        Ok(v.get("result").ok_or("连接请求失败")?.clone())
    }
    pub(super) fn codex_init(&mut self) -> Result<()> {
        self.result(json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"jelli","version":"1"},"capabilities":{"experimentalApi":true}}}))?;
        self.send(json!({"method":"initialized","params":{}}))?;
        Ok(())
    }
    pub(super) fn codex_account(&mut self) -> Result<Value> {
        self.result(json!({"id":2,"method":"account/read","params":{"refreshToken":false}}))
    }
    fn codex_models(&mut self, list: bool, selected: &str) -> Result<Vec<Value>> {
        if list {
            return Ok(self.codex_catalog(None)?.0);
        }
        // Both checks must be live, but neither depends on the other. Codex
        // can return the first model page while account/read is still waiting.
        self.send(json!({"id":2,"method":"account/read","params":{"refreshToken":false}}))?;
        if !selected.is_empty() {
            self.send(json!({"id":3,"method":"model/list","params":{"cursor":null}}))?;
        }
        let mut authenticated = false;
        let mut page = None;
        while !authenticated || (!selected.is_empty() && page.is_none()) {
            let reply = self.receive()?.ok_or("已停止连接")?;
            if reply.get("method").is_some() { continue; }
            match reply["id"].as_u64() {
                Some(2) => {
                    if let Some(e) = reply.get("error") {
                        return Err(text(e, "message").into());
                    }
                    let a = reply.get("result").ok_or("连接请求失败")?;
                    if a["account"].is_null() && a["requiresOpenaiAuth"] != false {
                        return Err("请先在终端运行 codex login，然后重新连接".into());
                    }
                    authenticated = true;
                }
                Some(3) if !selected.is_empty() => page = Some(reply),
                _ => {}
            }
        }
        if selected.is_empty() { return Ok(vec![]); }
        Ok(self.codex_catalog(page)?.0)
    }
    pub(super) fn codex_default_model(&mut self) -> Result<Option<String>> {
        let response = self.response(json!({"id":"defaults","method":"config/read",
            "params":{"cwd":env::current_dir()?,"includeLayers":false}}))?;
        if let Some(e) = response.get("error") && e["code"] != -32601 {
            return Err("无法读取 Codex 的默认模型，本轮未发送".into());
        }
        let model = field(&response["result"]["config"], "model");
        if !model.is_empty() {
            return Ok(Some(model.to_owned()));
        }
        Ok(self.codex_catalog(None)?.1)
    }
    fn codex_catalog(&mut self, mut first: Option<Value>) -> Result<(Vec<Value>, Option<String>)> {
        let mut models = vec![];
        let mut default = None;
        let mut cursor = Value::Null;
        let mut seen = std::collections::HashSet::new();
        loop {
            let v = match first.take() {
                Some(page) => page,
                None => self.response(json!({"id":3,"method":"model/list","params":{"cursor":cursor}}))?,
            };
            if v["error"]["code"] == -32601 {
                break;
            }
            if let Some(e) = v.get("error") {
                return Err(text(e, "message").into());
            }
            for m in items(&v["result"]["data"]) {
                let id = field(m, "model");
                if m["hidden"] != true && !id.is_empty() {
                    if m["isDefault"] == true {
                        default = Some(id.to_owned());
                    }
                    let efforts = items(&m["supportedReasoningEfforts"])
                        .map(|e| e["reasoningEffort"].clone())
                        .collect();
                    models.push(model(
                        id,
                        field(m, "displayName"),
                        "",
                        Value::Array(efforts),
                    ));
                }
            }
            cursor = v["result"]["nextCursor"].clone();
            if cursor.is_null() || cursor == "" {
                break;
            }
            if !seen.insert(cursor.clone()) {
                return Err("Codex 返回重复的模型分页".into());
            }
        }
        Ok((models, default))
    }
    fn pi_state(&mut self, cmd: &str) -> Result<Value> {
        let v = self.response(json!({"type":cmd,"id":cmd}))?;
        if v["type"] != "response" || v["success"] != true {
            return Err("Pi 未就绪，请检查本地模型配置".into());
        }
        Ok(v["data"].clone())
    }
    fn pi_models(&mut self, s: &Value, list: bool) -> Result<Vec<Value>> {
        let selected = &self.pi_state("get_state")?["model"];
        if !list || s["provider"] == "openai" {
            crate::connection::check_pi_provider(field(s, "provider"), field(selected, "provider"))?;
        }
        let available = self.pi_state("get_available_models")?;
        let same = |m: &Value| m["id"] == selected["id"] && m["provider"] == selected["provider"];
        if field(selected, "id").is_empty() || !items(&available["models"]).any(same) {
            return Err("Pi 未就绪，请先在终端配置可用的模型和登录".into());
        }
        let mut levels = json!([]);
        if !field(s, "model").is_empty() {
            if selected["provider"] != s["provider"] || selected["id"] != s["model"] {
                return Err("Pi 未使用所选模型".into());
            }
            if selected["reasoning"] == true {
                let v =
                    self.response(json!({"type":"get_available_thinking_levels","id":"levels"}))?;
                if v["success"] == true {
                    levels = v["data"]["levels"].clone()
                }
            }
        }
        Ok(items(&available["models"])
            .filter(|m| !field(m, "id").is_empty())
            .map(|m| {
                model(
                    field(m, "id"),
                    field(m, "name"),
                    field(m, "provider"),
                    if same(m) { levels.clone() } else { json!([]) },
                )
            })
            .collect())
    }
}
fn acp_models(info: &Value) -> Vec<Value> {
    let (choices, key) = if let Some(o) = acp::model_option(info) {
        (acp::choices(o), "value")
    } else {
        (
            items(&info["models"]["availableModels"]).collect(),
            "modelId",
        )
    };
    choices
        .into_iter()
        .filter(|m| !field(m, key).is_empty())
        .map(|m| model(field(m, key), field(m, "name"), "", json!([])))
        .collect()
}

fn select_acp(acp: &mut acp::Acp<'_>, info: &Value, models: &[Value], requested: &str) -> Result<()> {
    if !requested.is_empty() && !models.is_empty() && !models.iter().any(|m| m["id"] == requested) {
        return Err("所选 ACP 模型已不可用，请重新选择".into());
    }
    acp.model(info, requested)
}

type Check = (jelli::Settings, mpsc::Sender<std::result::Result<(), String>>);
#[derive(Clone)]
pub(crate) struct Prepared(mpsc::SyncSender<Check>);

impl Prepared {
    // A busy, expired or disconnected peer cannot vouch for a new selection.
    pub(crate) fn check(&self, settings: &jelli::Settings) -> Option<std::result::Result<(), String>> {
        let (tx, rx) = mpsc::channel();
        self.0.try_send((settings.clone(), tx)).ok()?;
        rx.recv().ok()
    }
}

// A running process may outlive an uninstall or upgrade. The next turn
// must still be able to launch the same executable from the same workspace.
type Identity = (u64, u64, i64, i64);
#[cfg(unix)]
fn identity(meta: fs::Metadata) -> Identity {
    use std::os::unix::fs::MetadataExt;
    (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())
}
#[cfg(windows)]
fn file_identity(path: &Path) -> Option<Identity> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::*;
    let file = fs::File::open(path).ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return None;
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    let time = info.ftLastWriteTime;
    let written = (i64::from(time.dwHighDateTime) << 32) | i64::from(time.dwLowDateTime);
    Some((u64::from(info.dwVolumeSerialNumber), index, written, file.metadata().ok()?.len() as i64))
}
#[cfg(unix)]
fn file_identity(path: &Path) -> Option<Identity> {
    path.metadata().ok().map(identity)
}
#[cfg(windows)]
fn launch_identity(binary: &str, cwd: &Path) -> Option<Identity> {
    let path = crate::platform::windows::resolve(binary, cwd)?;
    file_identity(&path)
}
#[cfg(unix)]
fn launch_identity(binary: &str, cwd: &Path) -> Option<Identity> {
    let path = if binary.contains('/') {
        cwd.join(binary)
    } else {
        executable(binary)?
    };
    let meta = path.metadata().ok()?;
    (meta.is_file() && meta.permissions().mode() & 0o111 != 0).then(|| identity(meta))
}

// Native engines may load credentials or provider settings just once. Reopen
// after a profile change, even if the old process can still answer requests.
fn profile_identity(kernel: &str, cwd: &Path) -> Vec<Option<Identity>> {
    let (var, fallback, names): (_, _, &[&str]) = match kernel {
        "codex" => ("CODEX_HOME", ".codex", &["auth.json", "config.toml"]),
        "pi" => ("PI_CODING_AGENT_DIR", ".pi/agent", &["auth.json", "settings.json", "models.json"]),
        _ => return vec![],
    };
    let root = env::var_os(var).map(|v| cwd.join(v))
        .unwrap_or_else(|| env::home_dir().unwrap_or_default().join(fallback));
    names.iter().map(|name| file_identity(&root.join(name))).collect()
}

pub(crate) fn catalog_identity(settings: &jelli::Settings) -> Option<(Identity, Vec<Option<Identity>>)> {
    let cwd = Path::new(&settings.workspace);
    let argv = probe_argv(&json!(settings)).ok()?;
    Some((launch_identity(&argv[0], cwd)?, profile_identity(&settings.kernel, cwd)))
}

// Only the temporary, tool-free discovery session is shared. No chat binding,
// prompt or approval state is carried over to the user's actual conversation.
pub(crate) fn prepare(settings: jelli::Settings) -> std::result::Result<(Value, Prepared), String> {
    let (ready, result) = mpsc::channel();
    let (send, requests) = mpsc::sync_channel::<Check>(1);
    thread::spawn(move || {
        let serve = || -> Result<()> {
            let k = &settings.kernel;
            if k == "pi" && matches!(settings.provider.as_str(), "openai" | "openai-codex") {
                return Err("请使用独立的 Pi 登录配置".into());
            }
            let deadline = Instant::now() + Duration::from_secs(timeout(k, "models"));
            let cwd = dunce::canonicalize(&settings.workspace)?;
            let mut cfg = json!(settings);
            let profile = profile_identity(k, &cwd);
            let (mut peer, argv, launch, native_rows) = with_pi_retry(&mut cfg, deadline, |s| {
                let argv = probe_argv(s)?;
                let launch = launch_identity(&argv[0], &cwd)
                    .ok_or_else(|| format!("找不到 {}，请安装本地 Agent 或检查可执行文件路径", argv[0]))?;
                let mut peer = Peer::start(&argv, Some(deadline), |cmd| {
                    cmd.current_dir(&cwd);
                    Ok(())
                })?;
                let rows = match k.as_str() {
                    "pi" => {
                        let mut rows = peer.pi_models(s, true)?;
                        rows.retain(|m| m["provider"] != "openai");
                        Some(rows)
                    }
                    "codex" => {
                        peer.codex_init()?;
                        Some(peer.codex_models(true, "")?)
                    }
                    _ => None,
                };
                Ok((peer, argv, launch, rows))
            })?;

            enum Session<'a> {
                Native(&'a mut Peer),
                Acp(acp::Acp<'a>, Value),
            }
            let (rows, mut session) = if let Some(rows) = native_rows {
                (rows, Session::Native(&mut peer))
            } else {
                let mut session = acp::Acp::new(&mut peer, k);
                session.initialize()?;
                let info = session.open_in("session/new", json!([]), "", &cwd)?;
                let rows = acp_models(&info);
                (rows, Session::Acp(session, info))
            };
            if ready.send(Ok(json!(rows))).is_err() { return Ok(()); }
            let expires = Instant::now() + Duration::from_secs(60);
            while let Some(left) = expires.checked_duration_since(Instant::now()) {
                let Ok((next, reply)) = requests.recv_timeout(left) else { break };
                if next.kernel != *k || next.workspace != settings.workspace
                    || probe_argv(&json!(next))? != argv
                    || dunce::canonicalize(&settings.workspace).ok().as_ref() != Some(&cwd)
                    || launch_identity(&argv[0], &cwd) != Some(launch)
                    || profile_identity(k, &cwd) != profile
                {
                    break;
                }
                let (check, lost) = match &mut session {
                    Session::Acp(acp, info) => {
                        // A default selection also requires a live acknowledgement.
                        let model = if next.acp_model.is_empty() { acp::default_model(info) } else { &next.acp_model };
                        if model.is_empty() || !next.thinking_effort.is_empty() { break; }
                        acp.peer.deadline = Some(Instant::now() + Duration::from_secs(8));
                        let selected = select_acp(acp, info, &rows, model);
                        // Some peers advertise a default without implementing
                        // set_model. A fresh handshake can verify that default.
                        if next.acp_model.is_empty() && selected.is_err() { break; }
                        (selected, acp.peer.lost)
                    }
                    Session::Native(peer) => {
                        let s = json!(next);
                        // Stale Pi selections retry discovery with CLI defaults.
                        // That fallback session cannot validate the original choice.
                        if k == "pi" && (s["provider"] != cfg["provider"] || s["model"] != cfg["model"]) {
                            break;
                        }
                        peer.deadline = Some(Instant::now() + Duration::from_secs(timeout(k, "probe")));
                        (peer.verify_native(&s), peer.lost)
                    }
                };
                if lost { break; }
                let failed = check.is_err();
                let _ = reply.send(check.map_err(|e| e.to_string()));
                if failed { break; }
            }
            Ok(())
        };
        if let Err(e) = serve() { let _ = ready.send(Err(e.to_string())); }
    });
    let rows = result.recv().map_err(|_| "模型查询已停止")??;
    Ok((rows, Prepared(send)))
}

fn probe_argv(s: &Value) -> Result<Vec<String>> {
    let k = field(s, "kernel");
    let mut argv = command(k, s)?;
    let selected = field(s, "model");
    match k {
        "codex" => argv.push("app-server".into()),
        "claude" => argv.extend(["auth", "status", "--json"].map(String::from)),
        "pi" => {
            argv.extend(
                [
                    "--mode",
                    "rpc",
                    "--no-extensions",
                    "--no-skills",
                    "--no-mcp",
                    "--no-context-files",
                    "--no-builtin-tools",
                    "--no-prompt-templates",
                    "--no-themes",
                    "--offline",
                    "--no-session",
                ]
                .map(String::from),
            );
            if selected.is_empty() && s["provider"] == "openai" {
                argv.extend(["--models", "openai/*"].map(String::from));
            } else if !selected.is_empty() && !field(s, "provider").is_empty() {
                argv.extend(
                    ["--provider", field(s, "provider"), "--model", selected].map(String::from),
                )
            }
        }
        _ => {}
    }
    Ok(argv)
}

impl Peer {
    fn verify_native(&mut self, s: &Value) -> Result<()> {
        let models = if s["kernel"] == "pi" {
            self.pi_models(s, false)?
        } else {
            self.codex_models(false, field(s, "codex_model"))?
        };
        check_selection(s, &models)
    }
}

fn probe(s: &Value, list: bool, deadline: Instant) -> Result<Vec<Value>> {
    let k = field(s, "kernel");
    let argv = probe_argv(s)?;
    if executable(&argv[0]).is_none() {
        return Err(format!("找不到 {}，请安装本地 Agent 或检查可执行文件路径", argv[0]).into());
    }
    let mut peer = Peer::start(&argv, Some(deadline), |_| Ok(()))?;
    if k == "codex" {
        peer.codex_init()?;
    }
    if !list && matches!(k, "pi" | "codex") {
        peer.verify_native(s)?;
        return Ok(vec![]);
    }
    let models = match k {
        "pi" => peer.pi_models(s, list)?,
        "claude" => {
            if peer.receive()?.ok_or("连接失败")?["loggedIn"] != true {
                return Err("请先在终端运行 claude auth login，然后重新连接".into());
            }
            vec![]
        }
        "codex" => peer.codex_models(true, "")?,
        _ => {
            let mut acp = acp::Acp::new(&mut peer, k);
            acp.initialize()?;
            let info = acp.open("session/new", json!([]), "")?;
            let models = acp_models(&info);
            if !list {
                select_acp(&mut acp, &info, &models, field(s, "acp_model"))?;
            }
            models
        }
    };
    if !list {
        check_selection(s, &models)?;
    }
    Ok(models)
}

fn check_selection(s: &Value, models: &[Value]) -> Result<()> {
    let k = field(s, "kernel");
    let selected = match k {
        "pi" => field(s, "model"),
        "codex" => field(s, "codex_model"),
        _ => "",
    };
    let picked = models
        .iter()
        .find(|m| m["id"] == selected && (k != "pi" || m["provider"] == s["provider"]));
    if !selected.is_empty() && picked.is_none() {
        return Err("所选模型已不可用，请重新选择".into());
    }
    let effort = field(s, "thinking_effort");
    if !effort.is_empty() && !picked.is_some_and(|m| items(&m["efforts"]).any(|v| v == effort))
    {
        return Err("此模型不支持所选思考强度".into());
    }
    Ok(())
}

fn with_pi_retry<T>(s: &mut Value, deadline: Instant, mut read: impl FnMut(&Value) -> Result<T>) -> Result<T> {
    match read(s) {
        Err(_) if s["kernel"] == "pi" && !field(s, "model").is_empty() && Instant::now() < deadline => {
            if s["provider"] != "openai" {
                s["provider"] = json!("");
            }
            s["model"] = json!("");
            read(s)
        }
        other => other,
    }
}
fn timeout(kernel: &str, action: &str) -> u64 {
    match kernel {
        "codex" => 25,
        _ if action == "resume" => 25,
        "qoder" if matches!(action, "models" | "probe") => 28,
        // Pi may retry without a stale model and ACP initializes a session before listing.
        _ if action == "models" => 16,
        _ => 8,
    }
}
pub fn run(action: &str) -> Result<()> {
    let mut s: Value = serde_json::from_reader(io::stdin())?;
    let deadline = Instant::now() + Duration::from_secs(timeout(field(&s, "kernel"), action));
    let value = match action {
        "metadata" => json!(metadata::read(&s)?),
        "discover" => inventory(&s, &Value::Null, true)?,
        "inventory" => inventory(&s["settings"], &s["profiles"], false)?,
        "models" if s["kernel"] == "claude" => json!([]),
        "models" => json!(with_pi_retry(&mut s, deadline, |cfg| probe(cfg, true, deadline))?),
        "resume" | "fork" if s["kernel"] == "codex" => {
            // Native forks inherit dynamic tools. A stale schema cannot safely
            // be presented as current, nor silently replaced by thread/start.
            if s["tool_schema"] != native::schema_id() {
                return Err("原会话的工具配置已变化，请选择新会话".into());
            }
            let mut argv = command("codex", &s)?;
            argv.push("app-server".into());
            let mut peer = Peer::start(&argv, Some(deadline), |_| Ok(()))?;
            peer.codex_init()?;
            let mut opts = native::codex_options(field(&s, "permission"), field(&s, "codex_model"))?;
            opts["threadId"] = json!(required(&s, "resume_thread")?);
            opts["excludeTurns"] = json!(true);
            let method = if action == "fork" {
                opts["deferGoalContinuation"] = json!(true);
                "thread/fork"
            } else {
                "thread/resume"
            };
            let thread = peer.codex_open(method, opts, s["automatic"] != true)?;
            peer.release_codex(&thread);
            json!(thread)
        }
        "resume" => {
            let kernel = field(&s, "kernel");
            if acp::needs_fresh(kernel, &s["previous_permission"], field(&s, "permission")) {
                return Err("权限已变化，无法恢复原会话，请选择新会话".into());
            }
            let mut peer = Peer::start(&command(kernel, &s)?, Some(deadline), |_| Ok(()))?;
            let mut acp = acp::Acp::new(&mut peer, kernel);
            let method = acp::resume_method(&acp.initialize()?)
                .ok_or("此引擎不支持恢复原会话，请选择新会话")?;
            // Loading history is sufficient. Never prompt or change the user's model here.
            acp.open(method, json!([]), &required(&s, "resume_thread")?)?;
            json!(true)
        }
        "probe" => {
            probe(&s, false, deadline)?;
            json!(true)
        }
        _ => return Err("未知连接操作".into()),
    };
    emit(value);
    Ok(())
}
