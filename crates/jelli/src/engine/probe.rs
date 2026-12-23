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
        self.codex_init()?;
        // Catalog reads need no account round trip. Keep authentication on connection probes.
        if !list {
            let a = self.codex_account()?;
            if a["account"].is_null() && a["requiresOpenaiAuth"] != false {
                return Err("请先在终端运行 codex login，然后重新连接".into());
            }
            if selected.is_empty() {
                return Ok(vec![]);
            }
        }
        Ok(self.codex_catalog()?.0)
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
        Ok(self.codex_catalog()?.1)
    }
    fn codex_catalog(&mut self) -> Result<(Vec<Value>, Option<String>)> {
        let mut models = vec![];
        let mut default = None;
        let mut cursor = Value::Null;
        let mut seen = std::collections::HashSet::new();
        loop {
            let v =
                self.response(json!({"id":3,"method":"model/list","params":{"cursor":cursor}}))?;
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

type Check = (String, mpsc::Sender<std::result::Result<(), String>>);
#[derive(Clone)]
pub(crate) struct Prepared(mpsc::SyncSender<Check>);

impl Prepared {
    // A busy, expired or disconnected peer cannot vouch for a new selection.
    pub(crate) fn check(&self, model: &str) -> Option<std::result::Result<(), String>> {
        let (tx, rx) = mpsc::channel();
        self.0.try_send((model.to_owned(), tx)).ok()?;
        rx.recv().ok()
    }
}

// A running process may outlive an uninstall or upgrade. The next turn
// must still be able to launch the same executable from the same workspace.
fn launch_identity(binary: &str, cwd: &Path) -> Option<(u64, u64, i64, i64)> {
    use std::os::unix::fs::MetadataExt;
    let path = if binary.contains('/') {
        cwd.join(binary)
    } else {
        executable(binary)?
    };
    let meta = path.metadata().ok()?;
    (meta.is_file() && meta.mode() & 0o111 != 0)
        .then(|| (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()))
}

// Only the temporary, tool-free discovery session is shared. No chat binding,
// prompt or approval state is carried over to the user's actual conversation.
pub(crate) fn prepare(settings: jelli::Settings) -> std::result::Result<(Value, Prepared), String> {
    let (ready, result) = mpsc::channel();
    let (send, requests) = mpsc::sync_channel::<Check>(1);
    thread::spawn(move || {
        let serve = || -> Result<()> {
            let k = &settings.kernel;
            let deadline = Instant::now() + Duration::from_secs(timeout(k, "models"));
            let cwd = fs::canonicalize(&settings.workspace)?;
            let argv = command(k, &json!(settings))?;
            let identity = launch_identity(&argv[0], &cwd)
                .ok_or_else(|| format!("找不到 {}，请安装本地 Agent 或检查可执行文件路径", argv[0]))?;
            let mut peer = Peer::start(&argv, Some(deadline), |cmd| {
                cmd.current_dir(&cwd);
                Ok(())
            })?;
            let mut acp = acp::Acp::new(&mut peer, k);
            acp.initialize()?;
            let info = acp.open_in("session/new", json!([]), "", &cwd)?;
            let rows = acp_models(&info);
            if ready.send(Ok(json!(rows))).is_err() { return Ok(()); }
            let expires = Instant::now() + Duration::from_secs(60);
            let default = acp::default_model(&info);
            while let Some(left) = expires.checked_duration_since(Instant::now()) {
                let Ok((model, reply)) = requests.recv_timeout(left) else { break };
                // Even a default selection needs a live acknowledgement. If the
                // peer did not advertise its default, use a fresh handshake.
                let model = if model.is_empty() { default } else { &model };
                if model.is_empty() || fs::canonicalize(&settings.workspace).ok().as_ref() != Some(&cwd)
                    || launch_identity(&argv[0], &cwd) != Some(identity)
                {
                    break;
                }
                acp.peer.deadline = Some(Instant::now() + Duration::from_secs(8));
                let check = select_acp(&mut acp, &info, &rows, model);
                if acp.peer.lost { break; }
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

fn probe(s: &Value, list: bool, deadline: Instant) -> Result<Vec<Value>> {
    let k = field(s, "kernel");
    let mut argv = command(k, s)?;
    if executable(&argv[0]).is_none() {
        return Err(format!("找不到 {}，请安装本地 Agent 或检查可执行文件路径", argv[0]).into());
    }
    let selected = match k {
        "pi" => field(s, "model"),
        "codex" => field(s, "codex_model"),
        _ => "",
    };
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
    let mut peer = Peer::start(&argv, Some(deadline), |_| Ok(()))?;
    let models = match k {
        "pi" => peer.pi_models(s, list)?,
        "claude" => {
            if peer.receive()?.ok_or("连接失败")?["loggedIn"] != true {
                return Err("请先在终端运行 claude auth login，然后重新连接".into());
            }
            vec![]
        }
        "codex" => peer.codex_models(list, selected)?,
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
    }
    Ok(models)
}
fn timeout(kernel: &str, action: &str) -> u64 {
    match kernel {
        "codex" => 25,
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
        "models" => match probe(&s, true, deadline) {
            Err(_)
                if s["kernel"] == "pi"
                    && !field(&s, "model").is_empty()
                    && Instant::now() < deadline =>
            {
                if s["provider"] != "openai" {
                    s["provider"] = json!("");
                }
                s["model"] = json!("");
                json!(probe(&s, true, deadline)?)
            }
            other => json!(other?),
        },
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
            let thread = peer.codex_open(method, opts)?;
            peer.release_codex(&thread);
            json!(thread)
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
