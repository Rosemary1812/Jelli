use super::*;
use sha2::{Digest, Sha256};

fn context_fingerprint(context: &Value) -> String {
    let agents: Vec<_> = items(&context["agents"])
        .map(|a| {
            json!({
                "id": a["id"],
                "name": a["name"],
                "duty": a["duty"],
                "kernel": a["kernel"],
            })
        })
        .collect();
    let out_of_band: Vec<_> = items(&context["recent_messages"])
        .filter(|m| {
            m["role"] == "agent"
                || (m["role"] == "assistant" && field(m, "text").starts_with("提醒你："))
        })
        .map(|m| json!({"role": m["role"], "text": m["text"]}))
        .collect();
    let stable = json!({
        "instructions": prompt::instructions(context),
        "agent_id": context["agent_id"],
        "name": context["name"],
        "kernel": context["kernel"],
        "workspace": context["workspace"],
        "agent_documents": context["agent_documents"],
        "agents": agents,
        "out_of_band": out_of_band,
    });
    format!("{:x}", Sha256::digest(stable.to_string().as_bytes()))
}

fn should_send_system(
    method: &str,
    previous_session: &str,
    current_session: &str,
    previous_fingerprint: &str,
    current_fingerprint: &str,
) -> bool {
    method == "session/new"
        || previous_session != current_session
        || previous_fingerprint != current_fingerprint
}
pub(super) struct Acp<'a> {
    resumable: bool,
    pub(super) peer: &'a mut Peer,
    seq: u64,
    auth: Value,
    session: String,
    full: bool,
    kernel: String,
    tools: HashMap<String, Value>,
}
pub(super) fn default_model(info: &Value) -> &str {
    model_option(info).map(|o| field(o, "currentValue"))
        .unwrap_or_else(|| field(&info["models"], "currentModelId"))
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
        "opencode" => ["jelli-supervised", "", "build"],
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
        if self.peer.cancelled || once.len() != 1 || field(once[0], "optionId").trim().is_empty() {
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
                        "tool_call" | "tool_call_update" => {
                            let entry = self.tools.entry(text(u, "toolCallId")).or_insert(json!({}));
                            merge(entry, u);
                            let kind = field(entry, "kind");
                            let title = field(entry, "title");
                            let tool_name = if !kind.is_empty() { kind } else { title };
                            let detail = if !kind.is_empty() && title != kind { title } else { "" };
                            if !tool_name.is_empty() {
                                emit(json!({"type":"tool_execution_start","toolName":tool_name,"detail":detail}));
                            }
                        }
                        "agent_message_chunk" if u["content"]["type"] == "text" => self.peer.delta(field(&u["content"], "text")),
                        _ => {}
                    }
                }
                _ => {}
            }
        }
    }
    pub fn initialize(&mut self) -> Result<Value> {
        let v = self.request("initialize", json!({"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"jelli","version":"1"}}))?;
        if v["protocolVersion"] != 1 {
            return Err("需要 ACP v1".into());
        }
        self.auth = v["authMethods"].clone();
        Ok(v["agentCapabilities"].clone())
    }
    pub fn open(&mut self, method: &str, servers: Value, session: &str) -> Result<Value> {
        self.open_in(method, servers, session, &env::current_dir()?)
    }
    pub(super) fn open_in(&mut self, method: &str, servers: Value, session: &str, cwd: &Path) -> Result<Value> {
        let mut cfg = json!({"cwd":cwd,"mcpServers":servers});
        if method != "session/new" {
            cfg["sessionId"] = json!(session)
        }
        let info = self.request(method, cfg)?;
        if method != "session/new" && info.get("sessionId").is_some_and(|actual| actual != session) {
            return Err("恢复的会话不匹配，本轮未发送".into());
        }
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
        let reply = if let Some(o) = model_option(info) {
            self.request(
                "session/set_config_option",
                json!({"sessionId":self.session,"configId":o["id"],"value":model}),
            )?
        } else if info["models"].is_object() {
            self.request(
                "session/set_model",
                json!({"sessionId":self.session,"modelId":model}),
            )?
        } else {
            return Err("此会话未提供模型选择，请清空模型 ID 使用 CLI 默认值".into());
        };
        // Legacy set_model returns an empty acknowledgement. A peer that
        // explicitly reports a different selection must not receive the prompt.
        let actual = model_option(&reply).and_then(|o| o["currentValue"].as_str())
            .or_else(|| reply["models"]["currentModelId"].as_str())
            .or_else(|| reply["currentModelId"].as_str());
        if actual.is_some_and(|selected| selected != model) {
            return Err("ACP 未使用所选模型，本轮未发送".into());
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
            return Err("Amp Orb 在远端项目控制权限，水母无法确认本轮权限".into());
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
            permission("ask", "此内核按自身规则执行，发给水母的授权请求逐次询问")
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
pub(super) fn needs_fresh(kernel: &str, previous: &Value, mode: &str) -> bool {
    previous != mode && (matches!(kernel, "dsh" | "goose") || kernel == "opencode" && mode == "full")
}

pub(super) fn resume_method(caps: &Value) -> Option<&'static str> {
    if caps["loadSession"] == true {
        Some("session/load")
    } else if caps["sessionCapabilities"]["resume"].is_object() {
        Some("session/resume")
    } else {
        None
    }
}

impl Turn {
    pub(super) fn acp_env(&self, cmd: &mut Command) -> Result<()> {
        match self.kernel.as_str() {
            "opencode" if self.mode != "full" => {
                let mut cfg: Value = serde_json::from_str(
                    &env::var("OPENCODE_CONFIG_CONTENT").unwrap_or("{}".into()),
                )?;
                cfg["agent"]["jelli-supervised"] = json!({"mode":"primary","description":"Jelli supervised conversation","permission":"ask"});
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
        context: &Value,
        address: &Path,
    ) -> Result<()> {
        peer.deadline = Some(Instant::now() + Duration::from_secs(60));
        let mut acp = Acp::new(peer, &self.kernel);
        let caps = acp.initialize()?;
        acp.resumable = resume_method(&caps).is_some();
        let mut server = tools::server(address)?;
        server["name"] = json!("jelli");
        server["env"] = json!([]);
        let fresh = needs_fresh(&self.kernel, &self.state["permission_mode"], &self.mode);
        let previous_session = field(&self.state, "session").to_owned();
        let requested = jelli::env_var("JELLI_ACP_MODEL").unwrap_or_default();
        // Legacy bindings did not record the selected model. Do not mistake
        // the first ordinary send after upgrade for a switch from default.
        let model_changed = !previous_session.is_empty()
            && self.state["acp_model"].as_str().is_some_and(|old| old != requested);
        if model_changed && (fresh || !acp.resumable) {
            return Err("此 ACP 无法在原会话切换模型，本轮未发送。请恢复原模型".into());
        }
        let previous_fingerprint = text(&self.state, "context_fingerprint");
        let fingerprint = context_fingerprint(context);
        let history = text(&self.state, "history");
        let method = if let Some(method) = resume_method(&caps)
            .filter(|_| !fresh && !previous_session.is_empty())
        {
            method
        } else {
            if self.state.is_object() {
                if !tools::is_channel() && !history.is_empty() {
                    if let Ok(clean) = tools::call("context", json!({"include_recent_messages": false})) {
                        system = prompt::render(&clean);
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
        let info = acp.open(method, json!([server]), &previous_session)?;
        let session = acp.session.clone();
        let send_system = tools::is_channel() || should_send_system(
            method,
            &previous_session,
            &session,
            &previous_fingerprint,
            &fingerprint,
        );
        // Omitting set_model on a loaded session would retain the last override.
        // Remember the default reported before the first override instead.
        let default_model = if method == "session/new" {
            default_model(&info).to_owned()
        } else {
            text(&self.state, "default_model")
        };
        let model = if model_changed && requested.is_empty() {
            if default_model.is_empty() {
                return Err("此 ACP 未提供会话默认模型，请明确选择模型。本轮未发送".into());
            }
            &default_model
        } else {
            &requested
        };
        acp.model(&info, model)?;
        let mut saved = json!({
            "history": history,
            "permission_mode": self.mode,
            "context_fingerprint": if send_system { "" } else { previous_fingerprint.as_str() },
            "acp_model": requested,
            "default_model": default_model,
            "resumable": acp.resumable
        });
        self.save(&session, saved.clone())?;
        acp.configure(&info, &self.mode, self.argv.iter().any(|s| s == "acp"))?;
        let prompt = if send_system {
            json!([{"type":"text","text":system},{"type":"text","text":message}])
        } else {
            json!([{"type":"text","text":message}])
        };
        let result = acp.request("session/prompt", json!({"sessionId":session,"prompt":prompt}))?;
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
                saved["history"] = json!(&h[start..]);
                saved["context_fingerprint"] = json!(fingerprint);
                self.save(&session, saved)?;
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

#[test]
fn resumed_acp_session_skips_system_prompt_unless_stable_context_changes() {
    let base = json!({
        "agent_id": "a1",
        "name": "小满",
        "kernel": "custom",
        "workspace": "/tmp/ws",
        "agent_documents": {"profile": "p1", "memory": "m1", "memory_revision": "r1"},
        "agents": [{"id": "a1", "name": "小满"}],
        "recent_messages": [{"role": "user", "text": "turn 1"}]
    });
    let mut only_messages_changed = base.clone();
    only_messages_changed["recent_messages"] = json!([
        {"role": "user", "text": "turn 1"},
        {"role": "assistant", "text": "reply 1"}
    ]);
    only_messages_changed["agents"] = json!([{
        "id": "a1",
        "name": "小满",
        "status": "running",
        "activity": "thinking",
        "last_message": "reply 1"
    }]);
    let mut memory_changed = base.clone();
    memory_changed["agent_documents"]["memory"] = json!("m2");
    let mut reminder_fired = only_messages_changed.clone();
    reminder_fired["recent_messages"] = json!([
        {"role": "user", "text": "turn 1"},
        {"role": "assistant", "text": "reply 1"},
        {"role": "assistant", "text": "提醒你：喝水"}
    ]);
    let mut task_supplemented = only_messages_changed.clone();
    task_supplemented["recent_messages"] = json!([
        {"role": "user", "text": "turn 1"},
        {"role": "assistant", "text": "reply 1"},
        {"role": "agent", "text": "向 执行 补充要求：加测试"}
    ]);

    let fp1 = context_fingerprint(&base);
    let mut channel_enabled = base.clone();
    channel_enabled["channel_enabled"] = json!(true);
    assert_ne!(fp1, context_fingerprint(&channel_enabled));
    let fp2 = context_fingerprint(&only_messages_changed);
    let fp3 = context_fingerprint(&memory_changed);
    let fp4 = context_fingerprint(&reminder_fired);
    let fp5 = context_fingerprint(&task_supplemented);
    assert_eq!(fp1, fp2);
    assert_ne!(fp1, fp3);
    assert_ne!(fp2, fp4);
    assert_ne!(fp2, fp5);

    assert!(should_send_system("session/new", "s1", "s1", &fp1, &fp1));
    assert!(!should_send_system("session/load", "s1", "s1", &fp1, &fp2));
    assert!(!should_send_system("session/resume", "s1", "s1", &fp1, &fp2));
    assert!(should_send_system("session/load", "s1", "s1", &fp1, &fp3));
    assert!(should_send_system("session/load", "s1", "s1", &fp2, &fp4));
    assert!(should_send_system("session/load", "s1", "s1", &fp2, &fp5));
    assert!(should_send_system("session/load", "s1", "s2", &fp1, &fp2));
    assert!(should_send_system("session/load", "s1", "s1", "", &fp1));
}
