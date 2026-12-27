use super::*;
use sha2::{Digest, Sha256};

const LEGACY_SCHEMA: &str = "6ef8fe0747e9a55b663c1354e66f25ed6dee9c47021df0c73cdd5e38ad368c93";
pub(super) fn schema_id() -> String {
    let compact = format!("{:x}", Sha256::digest(tools::SCHEMA.to_string()));
    // The same tools had a different JSON encoding in the Python adapter.
    if compact == "09aa5003385c7989a1448cabfb7d5a813105c4551b349bc554eb2dfc0996fca9" {
        LEGACY_SCHEMA.into()
    } else {
        compact
    }
}

fn codex_replies(method: &str, rid: &Value, params: &Value) -> super::ApprovalReplies {
    let answer = |decision: &str| json!({"id":rid,"result":{"decision":decision}});
    let offered = |choice: &str| {
        params["availableDecisions"]
            .as_array()
            .is_some_and(|choices| choices.iter().any(|d| d == choice))
    };
    let network = &params["networkApprovalContext"];
    let has_target = if network.is_null() {
        !field(params, "command").trim().is_empty()
    } else {
        !field(network, "host").trim().is_empty()
    };
    // A proposed execpolicy amendment may persist beyond this session. Never
    // synthesize a session choice from a prefix, or echo an amendment back.
    let session = method == "item/commandExecution/requestApproval"
        && (params["kind"].is_null() || params["kind"] == "command")
        && params["additionalPermissions"].is_null()
        && has_target
        && offered("acceptForSession");
    // Absent or null means the legacy binary prompt. Explicit lists are
    // authoritative, including empty lists and unfamiliar future variants.
    let legacy = params["availableDecisions"].is_null();
    let once = legacy || offered("accept");
    let mut options = Vec::new();
    if !legacy {
        if once {
            options.push("accept");
        }
        if session {
            options.push("acceptForSession");
        }
        if offered("decline") {
            options.push("decline");
        }
        if offered("cancel") || !offered("decline") {
            options.push("cancel");
        }
    }
    let deny = if legacy || offered("decline") {
        answer("decline")
    } else if offered("cancel") {
        answer("cancel")
    } else {
        // There is no supported negative decision. Fail the RPC rather
        // than grant access or invent a protocol decision.
        json!({"id":rid,"error":{"code":-32602,"message":"No supported refusal decision"}})
    };
    super::ApprovalReplies {
        once: once.then(|| answer("accept")),
        deny,
        session: session.then(|| answer("acceptForSession")),
        options,
    }
}

pub(super) fn codex_options(mode: &str, model: &str) -> Result<Value> {
    let (policy, reviewer, sandbox) = match mode {
        "ask" => ("on-request", "user", "read-only"),
        "auto" => ("on-request", "auto_review", "workspace-write"),
        "full" => ("never", "user", "danger-full-access"),
        _ => return Err("未知的对话权限".into()),
    };
    let mut opts = json!({"cwd":env::current_dir()?,"approvalPolicy":policy,
        "approvalsReviewer":reviewer,"sandbox":sandbox});
    if !model.is_empty() {
        opts["model"] = json!(model);
    }
    Ok(opts)
}

fn validate_open(method: &str, opts: &Value, result: &Value) -> Result<String> {
    let thread = required(&result["thread"], "id")?;
    if method == "thread/resume" && opts["threadId"] != thread {
        return Err("返回的会话编号不匹配".into());
    }
    if method == "thread/fork"
        && (opts["threadId"] == thread || result["thread"]["forkedFromId"] != opts["threadId"])
    {
        return Err("Codex 未从指定会话创建分支，仍保留原会话".into());
    }
    let actual = match result["approvalsReviewer"].as_str() {
        Some("guardian_subagent") => "auto_review",
        Some(s) => s,
        None => "user",
    };
    let sandbox = match field(opts, "sandbox") {
        "read-only" => "readOnly",
        "workspace-write" => "workspaceWrite",
        "danger-full-access" => "dangerFullAccess",
        _ => return Err("未知的沙盒配置".into()),
    };
    if result["approvalPolicy"] != opts["approvalPolicy"]
        || opts["approvalsReviewer"] != actual || result["sandbox"]["type"] != sandbox
    {
        return Err("Codex 返回的实际权限与所选模式不符，本轮未发送".into());
    }
    if !opts["model"].is_null() && result["model"] != opts["model"] {
        return Err("Codex 未使用所选模型，本轮未发送".into());
    }
    Ok(thread)
}

impl Peer {
    // Only the pre-delivery resume handshake may be replayed. In particular, a
    // missing turn/start response does not prove that the prompt was unsent.
    pub(super) fn codex_open(&mut self, method: &str, opts: Value, retry: bool) -> Result<String> {
        let source = field(&opts, "threadId");
        let mut delays = [150, 450, 900].into_iter().take(if retry { 3 } else { 0 });
        loop {
            let packet = self.response(json!({"id":"thread","method":method,"params":opts}))?;
            let Some(error) = packet.get("error") else {
                return validate_open(method, &opts, &packet["result"]);
            };
            let message = text(error, "message");
            let locked = method == "thread/resume" && error["code"] == -32600
                && !source.is_empty() && message == crate::connection::writer_error(source);
            if !locked {
                if message.contains("already has an active writer") {
                    return Err("Codex 返回了不匹配的会话占用错误，未切换会话".into());
                }
                return Err(message.into());
            }
            let Some(delay) = delays.next() else { return Err(message.into()) };
            thread::sleep(Duration::from_millis(delay));
        }
    }

    // Finish releasing our own writer before the daemon makes the next input
    // runnable. Older peers may not implement unsubscribe. Peer::drop still
    // terminates and waits for this exact app-server before reporting settlement.
    pub(super) fn release_codex(&mut self, thread: &str) {
        let deadline = Instant::now() + Duration::from_millis(500);
        let request = json!({"id":"release","method":"thread/unsubscribe","params":{"threadId":thread}});
        if writeln!(self.child.stdin.as_mut().unwrap(), "{request}").is_err() { return; }
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match self.events.recv_timeout(left) {
                Ok(Event::Packet(v)) => {
                    if (v["method"] == "thread/closed" && v["params"]["threadId"] == thread)
                        || (v["id"] == "release" && v["result"]["status"] != "unsubscribed")
                    {
                        break;
                    }
                }
                Ok(Event::Lost) | Err(_) => break,
                _ => {}
            }
        }
    }
}

impl Turn {
    pub(super) fn codex(&mut self, peer: &mut Peer, message: &str, system: &str) -> Result<()> {
        peer.deadline = Some(Instant::now() + Duration::from_secs(60));
        peer.codex_init()?;
        let schema = schema_id();
        let isolated = tools::is_channel();
        let mut model = jelli::env_var("JELLI_CODEX_MODEL").unwrap_or_default();
        let effort = jelli::env_var("JELLI_THINKING_EFFORT").unwrap_or_default();
        let overrides = json!({"model":!model.is_empty(), "effort":!effort.is_empty()});
        let resuming = !isolated && self.state["tool_schema"] == schema;
        // Without an explicit model, Codex resumes the previous turn's model
        // AND effort. Passing the configured model restores its default effort.
        let last = &self.state["overrides"];
        if resuming && model.is_empty()
            && (last.is_null() || last["model"] == true || (last["effort"] == true && effort.is_empty()))
        {
            match peer.codex_default_model()? {
                Some(default) => model = default,
                None if last.is_null() => {} // Legacy peer and binding with no recorded overrides.
                None => return Err("无法确定 Codex 默认模型，请明确选择模型，本轮未发送".into()),
            }
        }
        let mut opts = codex_options(&self.mode, &model)?;
        opts["developerInstructions"] = json!(system);
        let mut total = Value::Null;
        let method = if resuming {
            opts["threadId"] = json!(required(&self.state, "session")?);
            opts["excludeTurns"] = json!(true);
            total = self.state["reported_total"].clone();
            "thread/resume"
        } else {
            if self.require_resume {
                return Err("原会话或工具配置已变化，未发送消息，请重新选择恢复方式".into());
            }
            if isolated {
                opts["baseInstructions"] = json!("Coordinate this channel only via the two dynamic tools.");
                opts["environments"] = json!([]);
                opts["isolatedDynamicTools"] = json!(true);
                opts["ephemeral"] = json!(true);
            }
            let mut tools = tools::SCHEMA.clone();
            for tool in tools.as_array_mut().unwrap() {
                tool["type"] = json!("function")
            }
            opts["dynamicTools"] = tools;
            "thread/start"
        };
        let thread = peer.codex_open(method, opts, true)?;
        permission(&self.mode, "");
        // A rejected turn/start may leave the original override in the rollout.
        // Clear the reset only once the new turn has been accepted.
        let reset = overrides["model"] == false && !model.is_empty();
        let binding = |total: &Value| json!({"tool_schema":schema,"reported_total":total,"overrides":overrides});
        if !isolated && !reset {
            self.save(&thread, binding(&total))?;
        }
        let mut params = json!({"threadId":thread,"input":[{"type":"text","text":message}]});
        if !model.is_empty() {
            params["model"] = json!(model);
        }
        if !effort.is_empty() {
            params["effort"] = json!(effort)
        }
        peer.prompt(json!({"id":"turn","method":"turn/start","params":params}))?;
        let mut turn = String::new();
        let mut steering = None;
        let mut blocks = Vec::<(String, String)>::new();
        loop {
            let Some(v) = peer.receive_with(|peer, input| {
                let key = format!("steer:{}", id());
                peer.send(json!({"id":key,"method":"turn/steer","params":{
                    "threadId":thread,"expectedTurnId":turn,
                    "input":[{"type":"text","text":input["message"]}]
                }}))?;
                steering = Some((key, input["id"].clone()));
                Ok(())
            })? else {
                if !turn.is_empty() {
                    interrupt(peer, &thread, &turn)?
                }
                continue;
            };
            let rid = &v["id"];
            let p = &v["params"];
            let r = &v["result"];
            match field(&v, "method") {
                "" if steering.as_ref().is_some_and(|(key,_)| rid == key) => {
                    let (_, mid) = steering.take().unwrap();
                    if v.get("error").is_some() || r["turnId"] == turn {
                        emit(json!({"type":"response","command":"steer","id":mid,
                            "success":v.get("error").is_none()}));
                    }
                }
                "" if v.get("error").is_some() => return Err(text(&v["error"], "message").into()),
                "" if rid == "turn" => {
                    turn = required(&r["turn"], "id")?;
                    emit(json!({"type":"turn_started"}));
                    if reset { self.save(&thread, binding(&total))?; }
                    if peer.cancelled {
                        interrupt(peer, &thread, &turn)?
                    }
                }
                "" => {}
                "item/tool/call" => tools::dynamic(peer.tx.clone(), rid.clone(), p.clone()),
                method @ ("item/commandExecution/requestApproval"
                | "item/fileChange/requestApproval") => {
                    peer.request_approval(method, p, codex_replies(method, &rid, p));
                }
                "item/permissions/requestApproval" => {
                    let mut permissions = p["permissions"].clone();
                    if let Some(m) = permissions.as_object_mut() {
                        m.retain(|_, v| !v.is_null())
                    }
                    let answer = |permissions: Value| json!({"id":rid,"result":{"permissions":permissions,"scope":"turn"}});
                    peer.approve("Codex 请求本轮权限", p, answer(permissions), answer(json!({})));
                }
                _ if !rid.is_null() => peer.send(json!({"id":rid,"error":{"code":-32601,"message":"Unsupported Jelli request"}}))?,
                "item/started" => {
                    let item = &p["item"];
                    let kind = field(item, "type");
                    match kind {
                        "commandExecution" | "fileChange" | "mcpToolCall" | "webSearch" => {
                            let name = match kind {
                                "mcpToolCall" => {
                                    let t = field(item, "tool");
                                    if t.is_empty() { kind } else { t }
                                }
                                _ => kind,
                            };
                            emit(json!({"type":"tool_execution_start","toolName":name}));
                        }
                        _ => {}
                    }
                }
                "item/agentMessage/delta" => {
                    let key = text(p, "itemId");
                    if !peer.completed.contains(&key) {
                        let delta = field(p, "delta");
                        if let Some((_, body)) = blocks.iter_mut().find(|(k, _)| *k == key) {
                            body.push_str(delta);
                        } else {
                            blocks.push((key, delta.into()));
                        }
                        peer.delta(delta);
                    }
                }
                "item/completed" if p["item"]["type"] == "agentMessage" => {
                    let key = field(&p["item"], "id");
                    let buffered = blocks.iter().position(|(k, _)| k == key)
                        .or_else(|| blocks.iter().position(|(k, _)| k.is_empty()))
                        .map(|i| blocks.remove(i).1).unwrap_or_default();
                    let content = field(&p["item"], "text");
                    peer.complete(key, if content.is_empty() { &buffered } else { content });
                }
                "thread/tokenUsage/updated" if !turn.is_empty() && p["turnId"] == turn && p["threadId"] == thread => {
                    let u = &p["tokenUsage"];
                    if !u["total"].is_null() && u["total"] != total {
                        usage(&u["last"], "turn");
                        total = u["total"].clone();
                        if !isolated { self.save(&thread, binding(&total))?; }
                    }
                }
                "turn/completed" if !turn.is_empty() && (p["turn"].get("id").is_none() || p["turn"]["id"] == turn) => {
                    for (key, content) in blocks {
                        peer.complete(&key, &content);
                    }
                    if !isolated { peer.release_codex(&thread); }
                    match field(&p["turn"], "status") {
                        "interrupted" => peer.cancelled = true,
                        "completed" => peer.cancelled = false,
                        status => return Err(format!("{status} {}", p["turn"]["error"]).into()),
                    }
                    return Ok(());
                }
                _ => {}
            }
        }
    }
    pub(super) fn claude_args(
        &self,
        address: &Path,
        system: &str,
    ) -> Result<(Vec<String>, tempfile::TempDir)> {
        let mcp = json!({"mcpServers":{"jelli":tools::server(address)?}});
        // A Windows MCP address is a named pipe, not a filesystem directory.
        let prompt = tempfile::Builder::new().prefix("jelli-claude-").tempdir()?;
        crate::platform::private_dir(prompt.path())?;
        let path = prompt.path().join("system-prompt.txt");
        fs::File::create_new(&path)?.write_all(system.as_bytes())?;
        let allowed = items(&tools::SCHEMA)
            .map(|t| format!("mcp__jelli__{}", field(t, "name")))
            .collect::<Vec<_>>()
            .join(",");
        let mut args = [
            "-p",
            "--verbose",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--include-partial-messages",
            "--permission-prompts",
            "host",
            "--permission-prompt-tool",
            "stdio",
            "--append-system-prompt-file",
            path.to_str().ok_or("无效路径")?,
            "--strict-mcp-config",
            "--mcp-config",
            &mcp.to_string(),
            "--allowedTools",
            &allowed,
            "--permission-mode",
            self.claude_mode(),
            if self.state.is_object() {
                "--resume"
            } else {
                "--session-id"
            },
            &self.binding,
        ]
        .map(String::from)
        .to_vec();
        if tools::is_channel() {
            args.extend(["--tools".into(), String::new()]);
        }
        if let Ok(model) = jelli::env_var("JELLI_CLAUDE_MODEL")
            && !model.is_empty()
        {
            args.push("--model".into());
            args.push(model);
        }
        Ok((args, prompt))
    }
    fn claude_mode(&self) -> &str {
        self.native_mode(["manual", "auto", "bypassPermissions"])
    }
    pub(super) fn claude(&mut self, peer: &mut Peer, message: &str) -> Result<()> {
        let mode = self.claude_mode();
        peer.send(json!({"type":"control_request","request_id":"permission","request":{"subtype":"set_permission_mode","mode":mode}}))?;
        peer.deadline = Some(Instant::now() + Duration::from_secs(30));
        while let Some(v) = peer.receive()? {
            let ack = &v["response"];
            if v["type"] != "control_response" || ack["request_id"] != "permission" {
                continue;
            }
            let actual = &ack["response"]["mode"];
            if ack["subtype"] != "success"
                || !(actual == mode || mode == "manual" && actual == "default")
            {
                return Err(format!(
                    "Claude 未确认所选权限，本轮未发送：{} {actual}",
                    ack["error"]
                )
                .into());
            }
            break;
        }
        if peer.cancelled {
            return Ok(());
        }
        permission(&self.mode, "");
        let binding = self.binding.clone();
        peer.prompt(json!({"type":"user","session_id":binding,"message":{"role":"user","content":message},"parent_tool_use_id":null}))?;
        emit(json!({"type":"turn_started"}));
        while let Some(v) = peer.receive()? {
            match field(&v, "type") {
                "stream_event" if v["event"]["type"] == "content_block_start"
                    && v["event"]["content_block"]["type"] == "tool_use" =>
                {
                    let name = field(&v["event"]["content_block"], "name");
                    if !name.is_empty() {
                        emit(json!({"type":"tool_execution_start","toolName":name}));
                    }
                }
                "stream_event" if v["event"]["delta"]["type"] == "text_delta" => {
                    peer.delta(field(&v["event"]["delta"], "text"))
                }
                "control_request" => {
                    let p = &v["request"];
                    let rid = &v["request_id"];
                    if p["subtype"] == "can_use_tool" {
                        let answer = |response: Value| json!({"type":"control_response","response":{"subtype":"success","request_id":rid,"response":response}});
                        peer.approve(
                            field(p, "tool_name"),
                            &p["input"],
                            answer(json!({"behavior":"allow","updatedInput":p["input"]})),
                            answer(json!({"behavior":"deny","message":"用户拒绝"})),
                        );
                    } else {
                        peer.send(json!({"type":"control_response","response":{"subtype":"error","request_id":rid,"error":"Unsupported request"}}))?;
                    }
                }
                "assistant" => {
                    self.save(&binding, json!({}))?;
                    let message = &v["message"];
                    let content = items(&message["content"])
                        .filter(|b| b["type"] == "text")
                        .map(|b| field(b, "text")).collect::<String>();
                    let key = message["id"].as_str().unwrap_or_else(|| field(&v, "uuid"));
                    peer.complete(key, &content);
                }
                "result" => {
                    let u = &v["usage"];
                    if u.is_object() {
                        let input = [
                            "input_tokens",
                            "cache_read_input_tokens",
                            "cache_creation_input_tokens",
                        ]
                        .iter()
                        .try_fold(0u64, |sum, k| sum.checked_add(u[*k].as_u64()?));
                        let total = input.and_then(|n| n.checked_add(u["output_tokens"].as_u64()?));
                        usage(
                            &json!({"inputTokens":input.or(u["input_tokens"].as_u64()),"outputTokens":u["output_tokens"],"totalTokens":u["total_tokens"].as_u64().or(total)}),
                            "turn",
                        )
                    }
                    if v["is_error"] == true || v["subtype"] != "success" {
                        return Err(format!(
                            "{} {} {}",
                            field(&v, "subtype"),
                            field(&v, "result"),
                            v["errors"]
                        )
                        .into());
                    }
                    if !field(&v, "result").is_empty() && peer.last_message != field(&v, "result") {
                        peer.body = text(&v, "result")
                    }
                    self.save(&binding, json!({}))?;
                    return Ok(());
                }
                _ => {}
            }
        }
        Ok(())
    }
}
fn interrupt(peer: &mut Peer, thread: &str, turn: &str) -> Result<()> {
    peer.send(json!({"id":"interrupt","method":"turn/interrupt","params":{"threadId":thread,"turnId":turn}}))
}

#[cfg(test)]
#[test]
fn claude_prompt_is_a_private_file_independent_of_the_mcp_transport() {
    let bridge = tools::bridge().unwrap();
    let address = bridge.path().join(tools::socket_name());
    let turn = Turn {
        require_resume: false,
        kernel: "claude".into(),
        mode: "ask".into(),
        binding: id(),
        path: PathBuf::new(),
        state: Value::Null,
        argv: Vec::new(),
    };
    let system = "私人提示\nline two";
    let (args, prompt) = turn.claude_args(&address, system).unwrap();
    let argument = |flag| &args[args.iter().position(|a| a == flag).unwrap() + 1];
    let path = PathBuf::from(argument("--append-system-prompt-file"));
    let config: Value = serde_json::from_str(argument("--mcp-config")).unwrap();
    assert_eq!(config["mcpServers"]["jelli"]["args"][1], json!(address));
    assert!(!args.iter().any(|a| a.contains(system)));
    assert_eq!(fs::read_to_string(&path).unwrap(), system);
    assert_ne!(path.parent(), address.parent());
    assert_eq!(path.parent(), Some(prompt.path()));
    #[cfg(unix)]
    assert_eq!(fs::metadata(prompt.path()).unwrap().permissions().mode() & 0o777, 0o700);
    drop(prompt);
    assert!(!path.parent().unwrap().exists());
}

#[cfg(test)]
mod approval_tests {
    use super::*;

    const COMMAND: &str = "item/commandExecution/requestApproval";

    #[test]
    fn session_reply_is_explicit_and_bound_to_the_request() {
        let params = json!({
            "command": "git fetch origin",
            "networkApprovalContext": {"host":"github.com","protocol":"https"},
            "availableDecisions": ["accept", "acceptForSession", "decline"],
            "proposedExecpolicyAmendment": ["git", "fetch"]
        });
        let replies = || codex_replies(COMMAND, &json!(42), &params);
        let answer = |v: Value| replies().resolve(&v);
        assert_eq!(
            answer(json!({"confirmed":true,"forSession":true})),
            json!({"id":42,"result":{"decision":"acceptForSession"}})
        );
        assert_eq!(
            answer(json!({"confirmed":true}))["result"]["decision"],
            "accept"
        );
        assert_eq!(
            answer(json!({"confirmed":true,"forSession":true,"cancelled":true}))["result"]["decision"],
            "decline"
        );
        assert!(
            codex_replies("item/fileChange/requestApproval", &json!(43), &params)
                .session
                .is_none()
        );
    }

    #[test]
    fn codex_once_and_session_permissions_are_independent() {
        for method in [COMMAND, "item/fileChange/requestApproval"] {
            let replies = |choices: Value| {
                codex_replies(
                    method,
                    &json!(7),
                    &json!({
                        "command":"git status", "availableDecisions":choices
                    }),
                )
            };
            let confirm = json!({"confirmed":true});
            let legacy = codex_replies(method, &json!(7), &json!({}));
            assert!(legacy.options.is_empty());
            assert_eq!(legacy.resolve(&confirm)["result"]["decision"], "accept");
            assert_eq!(
                replies(Value::Null).resolve(&confirm)["result"]["decision"],
                "accept"
            );
            assert_eq!(
                replies(json!(["accept", "cancel"])).resolve(&confirm)["result"]["decision"],
                "accept"
            );
            let limited = || replies(json!(["acceptForSession", "cancel"]));
            assert_eq!(
                limited().options.contains(&"acceptForSession"),
                method == COMMAND
            );
            assert!(!limited().options.contains(&"accept"));
            assert_eq!(limited().resolve(&confirm)["result"]["decision"], "cancel");
            assert_eq!(
                limited().resolve(&json!({"confirmed":true,"forSession":true}))["result"]["decision"],
                if method == COMMAND {
                    "acceptForSession"
                } else {
                    "cancel"
                }
            );
            for choices in [
                json!([]),
                json!([{"acceptWithExecpolicyAmendment":{}}]),
                json!("invalid"),
            ] {
                let restricted = replies(choices);
                assert_eq!(restricted.options, ["cancel"]);
                assert!(restricted.resolve(&confirm).get("error").is_some());
            }
        }
    }

    #[test]
    fn never_infer_session_permission_or_persist_a_prefix() {
        let params = json!({
            "command":"git status", "availableDecisions":["accept","acceptForSession","decline"]
        });
        assert!(codex_replies(COMMAND, &json!(1), &params).session.is_some());
        for changes in [
            json!({"availableDecisions":null,"proposedExecpolicyAmendment":["git"]}),
            json!({"availableDecisions":["accept","decline",{"acceptWithExecpolicyAmendment":{"execpolicy_amendment":["git"]}}]}),
            json!({"additionalPermissions":{"network":{"enabled":true}}}),
            json!({"networkApprovalContext":{}}),
            json!({"kind":"writeStdin"}),
            json!({"command":null}),
        ] {
            let mut p = params.clone();
            p.as_object_mut()
                .unwrap()
                .extend(changes.as_object().unwrap().clone());
            let response = codex_replies(COMMAND, &json!(2), &p)
                .resolve(&json!({"confirmed":true,"forSession":true}));
            assert_eq!(response["result"]["decision"], "decline");
        }
    }
}
