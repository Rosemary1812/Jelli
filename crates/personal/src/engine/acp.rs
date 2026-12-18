use super::*;
pub(super) struct Acp<'a> {
    resumable: bool,
    peer: &'a mut Peer,
    seq: u64,
    auth: Value,
    session: String,
    full: bool,
    kernel: String,
    tools: HashMap<String, Value>,
}
pub(super) fn choices(o: &Value) -> Vec<&Value> {
    items(&o["options"])
        .flat_map(|g| match g["options"].as_array() {
            Some(v) => v.iter().collect(),
            None => vec![g],
        })
        .collect()
}
pub(super) fn model_option(info: &Value) -> Option<&Value> {
    items(&info["configOptions"]).find(|o| o["category"] == "model" || o["id"] == "model")
}
fn select(info: &Value, k: &str, wanted: &str) -> Option<(String, String, String)> {
    let modes = match k {
        "opencode" => ["tidepool-supervised", "", "build"],
        "goose" => ["approve", "smart_approve", "auto"],
        "kimi" => ["default", "yolo", "auto"],
        "devin" => ["ask", "smart", "bypass"],
        "copilot" => ["off", "auto", "on"],
        "qwen" => ["default", "auto", "yolo"],
        "antigravity" => ["default", "auto", "default"],
        "gemini" => ["default", "", "yolo"],
        "qoder" => ["default", "auto", "bypass_permissions"],
        "amp" => ["", "", "bypass"],
        _ => ["manual ask", "", "full-access bypassPermissions yolo"],
    };
    let mut selectors = vec![];
    for o in items(&info["configOptions"]) {
        let valid = match field(o, "category") {
            "" => matches!(
                field(o, "id"),
                "mode" | "permission" | "permission_mode" | "permissionMode" | "approval_mode"
            ),
            "mode" | "permission" | "permissions" => true,
            _ => false,
        };
        if valid {
            selectors.push((
                field(o, "id"),
                choices(o)
                    .into_iter()
                    .map(|v| field(v, "value"))
                    .collect::<Vec<_>>(),
            ))
        }
    }
    selectors.push((
        "",
        items(&info["modes"]["availableModes"])
            .map(|m| field(m, "id"))
            .collect(),
    ));
    for (mode, targets) in [("auto", modes[1]), ("ask", modes[0]), ("full", modes[2])] {
        if mode != wanted && !(mode == "ask" && wanted == "auto") {
            continue;
        }
        for (key, values) in &selectors {
            if k == "kimi" && mode == "auto" && !values.contains(&"auto") {
                continue;
            }
            if let Some(target) = targets.split_whitespace().find(|t| values.contains(t)) {
                return Some((mode.into(), key.to_string(), target.into()));
            }
        }
    }
    None
}
impl<'a> Acp<'a> {
    pub fn new(peer: &'a mut Peer, k: &str) -> Self {
        Self {
            resumable: false,
            peer,
            seq: 0,
            auth: Value::Null,
            session: String::new(),
            full: false,
            kernel: k.into(),
            tools: HashMap::new(),
        }
    }
    fn approval(&mut self, id: &Value, p: &Value) -> Result<()> {
        let tool = &p["toolCall"];
        let key = field(tool, "toolCallId");
        let mut detail = self.tools.get(key).cloned().unwrap_or(json!({}));
        merge(&mut detail, tool);
        let once: Vec<_> = items(&p["options"])
            .filter(|o| o["kind"] == "allow_once")
            .collect();
        let reply = |choice: Option<&Value>| {
            let outcome = match choice
                .and_then(|v| v.get("optionId"))
                .filter(|v| !v.is_null())
            {
                Some(option) => json!({"outcome":"selected","optionId":option}),
                None => json!({"outcome":"cancelled"}),
            };
            json!({"jsonrpc":"2.0","id":id,"result":{"outcome":outcome}})
        };
        let no = reply(items(&p["options"]).find(|o| o["kind"] == "reject_once"));
        if self.peer.cancelled || once.len() != 1 {
            return self.peer.send(no);
        }
        let yes = reply(Some(once[0]));
        if self.full && !(self.kernel == "antigravity" && key.starts_with("interaction_")) {
            return self.peer.send(yes);
        }
        detail["option"] = once[0]["name"].clone();
        self.peer.approve("ACP 工具授权", &detail, yes, no);
        Ok(())
    }
    fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        self.seq += 1;
        let packet = json!({"jsonrpc":"2.0","id":self.seq,"method":method,"params":params});
        let prompting = method == "session/prompt";
        if prompting {
            self.peer.prompt(packet)?;
            emit(json!({"type":"turn_started","resumable":self.resumable}))
        } else {
            self.peer.send(packet)?;
        }
        loop {
            let Some(v) = self.peer.receive()? else {
                if !prompting {
                    return Err("已停止连接".into());
                }
                self.peer.send(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":self.session}}))?;
                continue;
            };
            let id = &v["id"];
            let p = &v["params"];
            let active = prompting && p["sessionId"] == self.session;
            match field(&v, "method") {
                "" if id == self.seq => {
                    if let Some(e) = v.get("error") {
                        if e["code"] == -32000 {
                            if matches!(method, "session/new" | "session/load" | "session/resume") && items(&self.auth).any(|a| a["id"] == "cached_token") {
                                self.auth = Value::Null;
                                self.request("authenticate", json!({"methodId":"cached_token"}))?;
                                return self.request(method, params);
                            }
                            return Err(format!("{}；请在终端登录 {}", field(e, "message"), self.kernel).into());
                        }
                        return Err(text(e, "message").into());
                    }
                    return Ok(v.get("result").ok_or("无效的 ACP 响应")?.clone());
                }
                "" => {}
                "session/request_permission" if active && !id.is_null() => self.approval(id, p)?,
                _ if !id.is_null() => self.peer.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported client request"}}))?,
                "session/update" if active => {
                    let u = &p["update"];
                    match field(u, "sessionUpdate") {
                        "tool_call" | "tool_call_update" => merge(self.tools.entry(text(u, "toolCallId")).or_insert(json!({})), u),
                        "agent_message_chunk" if u["content"]["type"] == "text" => self.peer.delta(field(&u["content"], "text")),
                        _ => {}
                    }
                }
                _ => {}
            }
        }
    }
    pub fn initialize(&mut self) -> Result<Value> {
        let v = self.request("initialize", json!({"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"tidepool","version":"1"}}))?;
        if v["protocolVersion"] != 1 {
            return Err("需要 ACP v1".into());
        }
        self.auth = v["authMethods"].clone();
        Ok(v["agentCapabilities"].clone())
    }
    pub fn open(&mut self, method: &str, servers: Value, session: &str) -> Result<Value> {
        let mut cfg = json!({"cwd":env::current_dir()?,"mcpServers":servers});
        if method != "session/new" {
            cfg["sessionId"] = json!(session)
        }
        let info = self.request(method, cfg)?;
        self.session = if method == "session/new" {
            required(&info, "sessionId")?
        } else {
            session.into()
        };
        Ok(info)
    }
    pub fn model(&mut self, info: &Value, model: &str) -> Result<()> {
        if model.is_empty() {
            return Ok(());
        }
        if let Some(o) = model_option(info) {
            self.request(
                "session/set_config_option",
                json!({"sessionId":self.session,"configId":o["id"],"value":model}),
            )?;
        } else if info["models"].is_object() {
            self.request(
                "session/set_model",
                json!({"sessionId":self.session,"modelId":model}),
            )?;
        } else {
            return Err("此会话未提供模型选择，请清空模型 ID 使用 CLI 默认值".into());
        }
        Ok(())
    }
    fn configure(&mut self, info: &Value, wanted: &str, native_acp: bool) -> Result<()> {
        let k = self.kernel.clone();
        let fallback = "自动批准内核发来的一次性请求，内核自身的限制仍有效";
        if k == "amp"
            && items(&info["configOptions"])
                .any(|o| o["id"] == "execution-environment" && o["currentValue"] == "orb")
        {
            return Err("Amp Orb 在远端项目控制权限，水族馆无法确认本轮权限".into());
        }
        self.full = wanted == "full";
        if k == "dsh" {
            if self.full {
                permission("full", "DSH 完全访问")
            } else {
                permission("ask", "DSH 只读，扩大权限需要确认")
            }
        } else if k == "grok" {
            permission(wanted, "已设置 Grok 启动权限")
        } else if let Some((effective, key, target)) = select(info, &k, wanted) {
            if key.is_empty() {
                self.request(
                    "session/set_mode",
                    json!({"sessionId":self.session,"modeId":target}),
                )?;
            } else {
                let reply = self.request(
                    "session/set_config_option",
                    json!({"sessionId":self.session,"configId":key,"value":target}),
                )?;
                if !confirmed(&reply, &key, &target) {
                    return Err("内核未确认所选权限，本轮未发送".into());
                }
            }
            let detail = if k == "antigravity" && self.full {
                if native_acp {
                    "已请求 Antigravity 完全访问，组织策略仍有效"
                } else {
                    fallback
                }
            } else if k == "devin" && target == "ask" {
                "Devin 的询问模式仅回答问题，不修改代码"
            } else if effective != wanted {
                "此内核没有自动审批，本轮需要确认"
            } else {
                ""
            };
            permission(&effective, detail)
        } else if self.full {
            permission("full", fallback)
        } else if matches!(k.as_str(), "kiro" | "cursor") {
            permission("ask", "此内核按自身规则执行，发给水族馆的授权请求逐次询问")
        } else {
            return Err("当前 ACP 内核未提供可确认的受限权限模式，本轮未发送".into());
        }
        Ok(())
    }
}
fn merge(dest: &mut Value, src: &Value) {
    if let Some(m) = src.as_object() {
        dest.as_object_mut().unwrap().extend(m.clone())
    }
}
impl Turn {
    pub(super) fn acp_env(&self, cmd: &mut Command) -> Result<()> {
        match self.kernel.as_str() {
            "opencode" if self.mode != "full" => {
                let mut cfg: Value = serde_json::from_str(
                    &env::var("OPENCODE_CONFIG_CONTENT").unwrap_or("{}".into()),
                )?;
                cfg["agent"]["tidepool-supervised"] = json!({"mode":"primary","description":"Tidepool supervised conversation","permission":"ask"});
                cmd.env("OPENCODE_CONFIG_CONTENT", cfg.to_string());
            }
            "goose" => {
                cmd.env(
                    "GOOSE_MODE",
                    self.native_mode(["approve", "smart_approve", "auto"]),
                );
            }
            "dsh" => {
                cmd.env(
                    "DSH_PERMISSION_MODE",
                    if self.mode == "full" {
                        "danger-full-access"
                    } else {
                        "read-only"
                    },
                );
            }
            _ => {}
        }
        Ok(())
    }
    pub(super) fn acp(
        &mut self,
        peer: &mut Peer,
        message: &str,
        mut system: String,
        address: &Path,
    ) -> Result<()> {
        peer.deadline = Some(Instant::now() + Duration::from_secs(60));
        let mut acp = Acp::new(peer, &self.kernel);
        let caps = acp.initialize()?;
        acp.resumable = caps["loadSession"] == true || caps["sessionCapabilities"]["resume"].is_object();
        let mut server = tools::server(address)?;
        server["name"] = json!("tidepool");
        server["env"] = json!([]);
        let changed = self.state["permission_mode"] != self.mode;
        let fresh = changed
            && (matches!(self.kernel.as_str(), "dsh" | "goose")
                || self.kernel == "opencode" && self.mode == "full");
        let session = field(&self.state, "session");
        let history = text(&self.state, "history");
        let method = if !fresh && !session.is_empty() && caps["loadSession"] == true {
            "session/load"
        } else if !fresh && !session.is_empty() && caps["sessionCapabilities"]["resume"].is_object()
        {
            "session/resume"
        } else {
            if self.state.is_object() {
                if !history.is_empty() {
                    if let Ok(clean) = tools::call("context", json!({"include_recent_messages": false})) {
                        system = format!("{}{clean}", include_str!("instructions.txt"));
                    }
                }
                system.push_str(&format!(
                    "\n原内核无法恢复会话。以下是近期已完成的对话，仅作为背景：\n{history}"
                ))
            }
            "session/new"
        };
        if self.require_resume && method == "session/new" {
            return Err("原会话无法恢复，补充尚未发送。请核查执行记录后再继续".into());
        }
        let info = acp.open(method, json!([server]), session)?;
        if self.require_resume && info.get("sessionId").is_some_and(|actual| actual != session) {
            return Err("恢复的会话不匹配，补充尚未发送".into());
        }
        let session = acp.session.clone();
        self.save(
            &session,
            json!({"history":history,"permission_mode":self.mode}),
        )?;
        acp.model(&info, &env::var("PERSONAL_ACP_MODEL").unwrap_or_default())?;
        acp.configure(&info, &self.mode, self.argv.iter().any(|s| s == "acp"))?;
        let result = acp.request("session/prompt", json!({"sessionId":session,"prompt":[{"type":"text","text":system},{"type":"text","text":message}]}))?;
        usage(
            &result["usage"],
            if method == "session/new" {
                "turn"
            } else {
                "unconfirmed"
            },
        );
        match field(&result, "stopReason") {
            "cancelled" => peer.cancelled = true,
            "end_turn" => {
                peer.cancelled = false;
                let h = format!("{history}\n用户：{message}\n助手：{}", peer.body);
                let start = h.char_indices().rev().nth(15999).map_or(0, |(i, _)| i);
                self.save(
                    &session,
                    json!({"history":&h[start..],"permission_mode":self.mode}),
                )?;
            }
            reason => return Err(format!("ACP 回合未完成：{reason}").into()),
        }
        Ok(())
    }
}
#[test]
fn limited_modes_do_not_select_unsupervised_or_model_options() {
    for (k, ids, target) in [
        ("goose", ["auto", "approve"], "approve"),
        ("kimi", ["default", "yolo"], "default"),
    ] {
        let info = json!({"modes":{"availableModes":ids.map(|id|json!({"id":id}))}});
        assert_eq!(
            select(&info, k, "auto"),
            Some(("ask".into(), "".into(), target.into()))
        );
    }
    assert!(select(&json!({"configOptions":[{"id":"model","category":"model","options":[{"value":"ask"}]}]}), "custom", "ask").is_none());
}

fn confirmed(reply: &Value, key: &str, target: &str) -> bool {
    items(&reply["configOptions"]).any(|o| o["id"] == key && o["currentValue"] == target)
}
#[test]
fn copilot_requires_matching_permission_ack() {
    let info = json!({"configOptions":[{"id":"allow_all","category":"permissions","currentValue":"off","options":[{"value":"auto"}]}]});
    let (_, key, target) = select(&info, "copilot", "auto").unwrap();
    assert!(!confirmed(&info, &key, &target));
    assert!(confirmed(
        &json!({"configOptions":[{"id":"allow_all","currentValue":"auto"}]}),
        &key,
        &target
    ));
}
