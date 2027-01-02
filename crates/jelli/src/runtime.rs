use super::*;
use std::{
    io::{BufRead, BufReader},
    process::{ChildStdin, Stdio},
    time::Instant,
};

pub enum Control {
    Stop(String),
    Approval(String, String),
}
struct Process {
    child: platform::ManagedChild,
    stdin: Option<ChildStdin>,
    events: mpsc::Receiver<Value>,
}
impl Drop for Process {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            self.stdin.take();
            for _ in 0..20 {
                if self.child.try_wait().ok().flatten().is_some() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}
impl Process {
    fn send(&mut self, msg: Value) -> Result<(), String> {
        self.write_message(msg).map_err(|e| e.to_string())
    }

    fn write_message(&mut self, msg: Value) -> std::io::Result<()> {
        let stdin = self.stdin.as_mut().unwrap();
        writeln!(stdin, "{msg}")
            .and_then(|_| stdin.flush())
    }
}
fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}
fn start(app: &App, member: &Member, token: &str) -> Result<Process, String> {
    let settings = &member.settings;
    let dir = app.root.join("agents").join(&member.id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let command = match settings.kernel.as_str() {
        "pi" => PathBuf::from(&settings.pi_path),
        k if model::kernel(k).is_ok() => std::env::current_exe().map_err(|e|e.to_string())?,
        _ => return Err("不支持的内核".into()),
    };
    let mut cmd = platform::command(&command).map_err(|e| e.to_string())?;
    if settings.kernel != "pi" {
        cmd.arg("adapter");
    } else {
        let ext = jelli::env_os("JELLI_EXTENSION")
            .map(PathBuf::from)
            .unwrap_or_else(|| repo().join("extensions/coordinator.mjs"));
        cmd.args([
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
            "--session-id",
            &member.session,
            "--session-dir",
        ])
        .arg(&dir)
        .arg("--extension")
        .arg(ext);
        if !settings.thinking_effort.is_empty() {
            cmd.args(["--thinking", &settings.thinking_effort]);
        }
        if !settings.provider.is_empty() && !settings.model.is_empty() {
            cmd.args(["--provider", &settings.provider, "--model", &settings.model]);
        } else if !settings.model.is_empty() {
            cmd.args(["--model", &settings.model]);
        }
        if settings.provider == "openai" && settings.model.is_empty() {
            // Pi requires --model with --provider. Restrict its default instead.
            cmd.args(["--models", "openai/*"]);
        }
        connection::configure_pi(&mut cmd, settings, &app.root)?;
    }
    cmd.env_remove("PERSONAL_CHANNEL_PROMPT").env_remove("PERSONAL_CHANNEL_TOOLS");
    cmd.env_remove("JELLI_CHANNEL_PROMPT").env_remove("JELLI_CHANNEL_TOOLS");
    if member.id == crate::channel::COORDINATOR {
        cmd.env("JELLI_CHANNEL_PROMPT", include_str!("engine/channel.txt"));
        if settings.kernel == "pi" {
            cmd.env("JELLI_CHANNEL_TOOLS", include_str!("../../../extensions/channel-tools.json"));
        }
    }
    cmd.env("JELLI_KERNEL", &settings.kernel)
        .env("JELLI_ENDPOINT", format!("http://{}/rpc", app.address))
        .env("JELLI_ENGINE_TOKEN", token)
        .env("JELLI_PERMISSION_MODE", member.permission.label())
        .env("JELLI_AGENT_ID", member.identity())
        .env("JELLI_AGENT_SESSION", &member.session)
        .env("JELLI_AGENT_DIR", &dir)
        .env("JELLI_AGENT_NAME", &settings.name)
        .env("JELLI_ACP_COMMAND", &settings.acp_command)
        .env("JELLI_ACP_ARGS", json!(&settings.acp_args).to_string())
        .env("JELLI_ACP_MODEL", &settings.acp_model)
        .env("JELLI_CODEX", &settings.codex_path)
        .env("JELLI_CODEX_MODEL", &settings.codex_model)
        .env("JELLI_CLAUDE_MODEL", &settings.model)
        .env("JELLI_THINKING_EFFORT", &settings.thinking_effort)
        .current_dir(&settings.workspace)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if settings.kernel == "pi" && settings.provider == "openai" {
            // Provider diagnostics can contain the rejected key. Only retain sanitized RPC errors.
            Stdio::null()
        } else {
            Stdio::from(OpenOptions::new()
                .append(true)
                .create(true)
                .open(dir.join("engine.log"))
                .map_err(|e| e.to_string())?)
        });
    // Existing Pi extensions read the old names directly. Only the trusted
    // Pi process gets the aliases, never external ACP or native CLI peers.
    if settings.kernel == "pi" {
        let aliases: Vec<_> = cmd.get_envs().filter_map(|(key, value)| {
            let suffix = key.to_str()?.strip_prefix("JELLI_")?;
            Some((format!("PERSONAL_{suffix}"), value?.to_owned()))
        }).collect();
        cmd.envs(aliases);
    }
    let mut child = platform::spawn_adapter(&mut cmd).map_err(|e| {
        format!(
            "启动 {} 内核失败（{}）：{}",
            settings.kernel,
            command.display(),
            e
        )
    })?;
    let stdout = child.stdout.take().unwrap();
    let stdin = child.stdin.take().unwrap();
    let (tx, events) = mpsc::channel();
    let process = Process { child, stdin: Some(stdin), events };
    std::thread::Builder::new().spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str(&line) {
                if tx.send(v).is_err() {
                    break;
                }
            }
        }
    }).map_err(|e| format!("启动内核输出读取线程失败：{e}"))?;
    Ok(process)
}

fn background(m: &Member) -> bool {
    !m.owner_id.is_empty() && m.id != crate::channel::COORDINATOR
}

// Reserve a worker before consuming handoff, recording usage or marking a turn sending.
// If persistence fails, dropping all reservations releases the idle workers.
fn reserve_turns<T>(
    w: &mut Workspace,
    limit: Option<usize>,
    mut reserve: impl FnMut() -> std::io::Result<T>,
) -> Result<(Vec<(T, Member, Input)>, Option<std::io::Error>), String> {
    let mut active = w.members.values().filter(|m| background(m) && m.sending()).count();
    let mut pressure = None;
    let mut jobs = Vec::new();
    let mut candidates: Vec<_> = w.members.values()
        .filter(|m| w.channel_enabled || m.id != crate::channel::COORDINATOR)
        .filter(|m| m.setup() == "ready" && !m.sending() && m.queue.iter().any(|q| q.status == "queued"))
        .map(|m| m.id.clone()).collect();
    // Prefer the visible conversation, then older background tasks.
    let order: HashMap<_, _> = w.tasks.iter().enumerate().map(|(i,t)| (t.id.clone(), i + 1)).collect();
    candidates.sort_by_key(|aid| order.get(aid).copied().unwrap_or(0));
    for aid in candidates {
        // A suspended consultation must not block later chat messages.
        let Some(queued) = w.members[&aid].queue.iter().find(|q| {
            q.status == "queued" && (w.channel_enabled || !w.channel_inquiry(&q.id))
        }) else { continue };
        if let Some(reason) = w.pending_directory_review(&aid) {
            let m = w.member_mut(&aid)?;
            m.activity = reason;
            m.status = "waiting".into();
            continue;
        }
        let task = background(&w.members[&aid]);
        if task && limit.is_some_and(|max| active >= max) {
            let m = w.member_mut(&aid)?;
            m.status = "waiting".into();
            m.activity = "等待后台任务空位".into();
            continue;
        }
        let worker = if pressure.is_none() {
            reserve().map_err(|error| pressure = Some(error)).ok()
        } else { None };
        let Some(worker) = worker else {
            let m = w.member_mut(&aid)?;
            m.status = "waiting".into();
            m.activity = "系统资源不足，等待重试".into();
            continue;
        };
        if task { active += 1; }
        let owner_permission = w.member(w.members[&aid].identity())?.permission;
        let assigned_cap = queued.assignment.as_ref()
            .and_then(|id| w.tasks.iter().find(|t| &t.id == id))
            .map(model::task_ceiling).unwrap_or(model::Permission::Full);
        let queued_id = queued.id.clone();
        let use_handoff = w.members[&aid].engine_for(Some(queued)).1 == w.members[&aid].session;
        let member = w.member_mut(&aid)?;
        let handoff = if use_handoff {
            member.queue.iter().position(|q| q.status == "handoff")
                .map(|idx| member.queue.remove(idx).text)
        } else { None };
        let q = member.queue.iter_mut().find(|q| q.id == queued_id).unwrap();
        if let Some(history) = handoff {
            q.attach_handoff(history);
        }
        let mode = q.permission_cap.unwrap_or(owner_permission)
            .min(owner_permission).min(member.permission).min(assigned_cap);
        let mode = if aid == crate::channel::COORDINATOR { model::Permission::Ask } else { mode };
        // A manual retry must never gain permissions granted after this attempt.
        if q.assignment.is_none() && q.parent.is_empty() && !q.id.starts_with("routine:") {
            q.permission_cap = Some(mode);
        }
        q.status = "sending".into();
        let q = q.clone();
        member.status = "running".into();
        member.error.clear();
        member.activity = "正在连接内核".into();
        member.last_active_at = now();
        member.delivery(&q.id, "sending");
        member.effective_permission = None;
        member.permission_detail.clear();
        let (engine, session) = member.engine_for(Some(&q));
        let (engine, session) = (engine.clone(), session.to_owned());
        if engine.kernel == "pi" {
            member.effective_permission = Some(if mode == model::Permission::Auto {
                member.permission_detail = "Pi 不提供自动审批，涉及更改的工具会询问你".into();
                model::Permission::Ask
            } else {
                mode
            });
        }
        member.usage.insert(q.id.clone(), local_settings::TurnUsage::start(&engine));
        let mut member = member.clone();
        member.settings = engine;
        member.session = session;
        member.permission = mode;
        if !w.channel_inquiry(&q.id) && let Some(t) = w.tasks.iter_mut().find(|t| Some(&t.id) == q.assignment.as_ref()) {
            t.status = "running".into();
            t.session = member.session.clone();
            t.turn = q.id.clone();
        }
        jobs.push((worker, member, q));
    }
    Ok((jobs, pressure))
}

type Turn = (Member, Input, mpsc::Receiver<Control>);

fn reserve_worker(app: App) -> std::io::Result<mpsc::Sender<Turn>> {
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new().spawn(move || {
        if let Ok((member, input, controls)) = rx.recv() {
            execute(app, member, input, controls);
        }
    })?;
    Ok(tx)
}

fn dispatch(app: &App, limit: Option<usize>) -> Result<(), String> {
    // Keep the committed state private until stops can reach all admitted workers.
    // No worker startup, database I/O or waiting under the control registry lock.
    let mut db = app.db.lock().unwrap();
    let (turns, pressure) = app.edit_locked(&mut db, |w| {
        reserve_turns(w, limit, || reserve_worker(app.clone()))
    })?;
    let mut disconnected = Vec::new();
    let mut controls = app.controls.lock().unwrap();
    for (worker, member, input) in turns {
        let (tx, rx) = mpsc::channel();
        controls.insert(member.id.clone(), tx);
        if let Err(error) = worker.send((member, input, rx)) {
            disconnected.push(error.0);
        }
    }
    drop(controls);
    drop(db);
    for (member, input, _) in disconnected {
        let status = match failure_status(&member, &input, false, false) {
            "unstarted" => "failed",
            other => other,
        };
        complete(app, member, input, Outcome {
            status, body: String::new(), reason: "执行线程已断开，未发送输入".into(),
        });
    }
    match pressure {
        Some(error) => Err(format!("无法启动执行线程，等待重试：{error}")),
        None => Ok(()),
    }
}

pub fn schedule(app: App, jobs: mpsc::Receiver<()>) {
    let limit = jelli::env_var("JELLI_MAX_BACKGROUND_TASKS").ok().and_then(|value| {
        let limit = value.parse::<std::num::NonZeroUsize>().ok();
        if limit.is_none() { eprintln!("忽略无效的 JELLI_MAX_BACKGROUND_TASKS，请指定正整数"); }
        limit.map(|n| n.get())
    });
    while jobs.recv().is_ok() {
        if let Err(error) = dispatch(&app, limit) {
            eprintln!("内核派发异常：{error}");
            std::thread::sleep(Duration::from_secs(2));
            app.wake_pending();
        }
    }
}

fn execute(app: App, member: Member, input: Input, rx: mpsc::Receiver<Control>) {
    let token = id();
    app.tokens.lock().unwrap().insert(token.clone(), member.id.clone());
    let mut outcome = run_turn(&app, &member, &input, &token, &rx);
    // Only retry when the engine never received the prompt.
    for delay in [2, 5] {
        if outcome.status != "unstarted" { break; }
        if rx.recv_timeout(Duration::from_secs(delay)).is_ok() {
            outcome.status = "cancelled";
            outcome.reason = "等待重试时已停止".into();
            break;
        }
        outcome = run_turn(&app, &member, &input, &token, &rx);
    }
    if outcome.status == "unstarted" {
        outcome.status = "failed";
    }
    if input.id.starts_with("routine:") && outcome.status == "review"
        && outcome.body.trim().is_empty()
    {
        outcome.status = "failed";
        outcome.reason = "内核未返回结果".into();
    }
    app.tokens.lock().unwrap().remove(&token);
    complete(&app, member, input, outcome);
}

fn complete(app: &App, member: Member, input: Input, outcome: Outcome) {
    app.controls.lock().unwrap().remove(&member.id);
    // Keep the durable sending reservation until the outcome and its report
    // commit together. Retrying this write never reruns the engine.
    while let Err(error) = app.edit(|w| {
        w.member_mut(&member.id)?.in_flight = false;
        w.finish(&member.id, &input, &outcome.body, outcome.status, &outcome.reason);
        Ok(())
    }) {
        eprintln!("无法保存内核执行结果：{error}");
        std::thread::sleep(Duration::from_secs(2));
    }
    app.wake_pending();
    if member.id != crate::channel::COORDINATOR && outcome.status == "review" && outcome.reason.is_empty()
        && !app.db.lock().unwrap().state.channel_inquiry(&input.id) {
        app.notify_result(&member.id, &input.id, &outcome.body);
    }
}
struct Outcome {
    body: String,
    status: &'static str,
    reason: String,
}
fn failure_status(member: &Member, q: &Input, submitted: bool, sent: bool) -> &'static str {
    if !submitted && q.id.starts_with("routine:") {
        "unstarted"
    } else if !submitted && q.parent.is_empty() && q.assignment.is_none()
        && q.joined.is_empty() && !q.standalone && !q.id.starts_with("ui-event-")
        && member.messages.iter().any(|m| m.id == q.id && m.role == "user")
    {
        "not_sent"
    } else if sent {
        "unknown"
    } else if !q.parent.is_empty() {
        "unsent"
    } else {
        "failed"
    }
}

fn approval_reply(original: Value, decision: &str) -> Value {
    let for_session = decision == "acceptForSession";
    let confirmed = decision == "accept" || for_session;
    let mut response = json!({"type":"extension_ui_response","id":original,"confirmed":confirmed,"cancelled":!confirmed});
    if for_session {
        response["forSession"] = json!(true);
    }
    response
}

fn run_turn(
    app: &App,
    member: &Member,
    q: &Input,
    token: &str,
    rx: &mpsc::Receiver<Control>,
) -> Outcome {
    let managed_api = member.settings.kernel == "pi" && member.settings.provider == "openai";
    let mut sent = false;
    // Process startup failures are safe to retry. Once a prompt is submitted,
    // only a local adapter that never wrote it to its peer can attest non-delivery.
    let mut submitted = false;
    let mut body = String::new();
    let mut failure = String::new();
    let mut aborted = false;
    let mut continuing = false;
    let aid = &member.id;
    let result = (|| -> Result<(), String> {
        app.require_engine_enabled(&member.settings)?;
        execution_dir::prepare(app, member)?;
        let mut p = start(app, member, token)?;
        p.send(json!({"id":"state","type":"get_state"}))?;
        let mut deadline = Some(Instant::now() + Duration::from_secs(25));
        let direct = matches!(member.settings.kernel.as_str(), "codex" | "pi");
        let mut ready = false;
        let mut reply_to = member.messages.iter().find(|m| m.id == q.id)
            .map(|m| m.reply_to.clone()).unwrap_or_default();
        let mut resumable = false;
        let mut steering: Option<String> = None;
        let mut stale = false;
        let mut approval_ids = HashMap::new();
        let mut stream = String::new();
        let mut completed = std::collections::HashSet::new();
        let mut last_anonymous = None;
        loop {
            for control in rx.try_iter() {
                match control {
                    Control::Stop(mid) if mid == q.id => {
                        ready = false;
                        if continuing { continue; }
                        if !sent {
                            aborted = true;
                            return Ok(());
                        }
                        p.send(json!({"id":"stop","type":"abort"}))?;
                        // Pi extensions can still be awaiting a UI response after
                        // abort. Release the prompts without granting permission.
                        for (_, original) in approval_ids.drain() {
                            if member.settings.kernel == "pi" {
                                // A settled engine may already have closed stdin.
                                let _ = p.write_message(approval_reply(original, "decline"));
                            }
                        }
                        deadline = Some(Instant::now() + Duration::from_secs(12));
                    }
                    Control::Approval(key, decision) => {
                        // The wake-up is queued while editing. Only a committed decision
                        // may consume the request or reach the engine.
                        if app.approval_committed(aid, &key, &decision)
                            && let Some(original) = approval_ids.remove(&key) {
                            p.send(approval_reply(original, &decision))?;
                        }
                    }
                    _ => {}
                }
            }
            // Superseding a task expires its approvals without a user click. Resolve
            // every outstanding adapter request so the queued revision can run.
            if !approval_ids.is_empty() && q.assignment.as_deref().is_some_and(|tid|
                !app.db.lock().unwrap().state.approval_task_current(tid, q.revision))
            {
                for (_, original) in approval_ids.drain() {
                    p.send(approval_reply(original, "decline"))?;
                }
            }
            if ready && steering.is_none() && approval_ids.is_empty()
                && let Some(input) = app.guidance(aid, q, member.permission, direct, resumable)? {
                if direct {
                    let key = format!("guide:{}", input.id);
                    p.send(json!({"type":"steer","id":key,"message":input.text}))?;
                    steering = Some(input.id);
                    stale |= !stream.is_empty();
                } else {
                    ready = false;
                    if resumable {
                        // A settled adapter can close stdin before the abort arrives.
                        // Drain its final events, but only count an abort we sent.
                        continuing = match p.write_message(json!({"id":"stop","type":"abort"})) {
                            Ok(()) => true,
                            Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => false,
                            Err(e) => return Err(e.to_string()),
                        };
                        deadline = Some(Instant::now() + Duration::from_secs(12));
                    }
                }
            }
            if deadline.is_some_and(|d| Instant::now() > d) {
                return Err("内核连接或停止超时；请检查执行记录".into());
            }
            let v = match p.events.recv_timeout(Duration::from_millis(100)) {
                Ok(v) => v,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err("内核连接中断；请检查执行记录".into()),
            };
            match v["type"].as_str().unwrap_or_default() {
                "response" if v["id"] == "state" && !sent => {
                    if v["success"] != true {
                        return Err(openai_key::safe_error(text(&v, "error"), managed_api));
                    }
                    if member.settings.kernel == "pi" {
                        connection::check_pi_provider(
                            &member.settings.provider, &text(&v["data"]["model"], "provider"),
                        )?;
                    }
                    deadline = None;
                    sent = true;
                    submitted = true;
                    let message = q.prompt_text();
                    let mut prompt = json!({"type":"prompt","id":q.id,"message":message});
                    if member.exchange_sender(q).is_some() {
                        prompt["message"] = json!(format!(
                            "[独立私信回合] 普通回复自动记入双方往来，发信方可查询，无需再调用 agent_message。若另需告知用户，请单独调用 message_user。\n{}",
                            message
                        ));
                    }
                    if q.require_resume { prompt["requireResume"] = json!(true); }
                    p.send(prompt)?;
                }
                "response" if v["command"] == "steer" &&
                    steering.as_ref().is_some_and(|mid| v["id"] == format!("guide:{mid}")) => {
                    let mid = steering.take().unwrap();
                    let accepted = v["success"] == true;
                    app.edit(|w| {
                        let a = w.member_mut(aid)?;
                        if accepted {
                            if let Some(m) = a.messages.iter().find(|m| m.id == mid) {
                                reply_to = m.reply_to.clone();
                            }
                            if member.settings.kernel == "pi" && v["data"]["disposition"] == "queued" {
                                a.delivery(&mid, "accepted");
                            } else {
                                a.delivery(&mid, "guided");
                                a.queue.retain(|i| i.id != mid);
                            }
                        } else {
                            a.delivery(&mid, "deferred");
                        }
                        Ok(())
                    })?;
                }
                "turn_started" | "agent_start" if sent => {
                    ready = true;
                    resumable = v["resumable"] == true;
                    app.update_activity(aid, "正在回复".into(), true)?;
                }
                "response" if v["id"] == q.id && v["success"] == false => {
                    sent = false;
                    return Err(openai_key::safe_error(text(&v, "error"), managed_api));
                }
                "response" if v["command"] == "abort" && v["success"] == true && !sent => {
                    aborted = true;
                    return Ok(());
                }
                "message_end" if v["message"]["role"] == "user" && member.settings.kernel == "pi" => {
                    let content = message_text(&v["message"]);
                    app.edit(|w| {
                        let a = w.member_mut(aid)?;
                        if let Some(i) = a.queue.iter().position(|i| i.parent == q.id && i.status == "accepted" && i.text == content) {
                            let mid = a.queue[i].id.clone();
                            a.delivery(&mid, "guided");
                            a.queue.remove(i);
                        }
                        Ok(())
                    })?;
                }
                "message_start" if v["message"]["role"] == "assistant" => {
                    last_anonymous = None;
                    if sent && member.settings.kernel == "pi" { ready = true; }
                    stream.clear();
                }
                "message_update" if v["assistantMessageEvent"]["type"] == "text_delta" => {
                    last_anonymous = None;
                    stale |= steering.is_some();
                    stream.push_str(&text(&v["assistantMessageEvent"], "delta"));
                }
                "message_end" if v["message"]["role"] == "assistant" => {
                    let key = text(&v["message"], "id");
                    if key.is_empty() && member.settings.kernel == "pi" {
                        if last_anonymous.as_ref() == Some(&v["message"]) { continue; }
                        last_anonymous = Some(v["message"].clone());
                    } else if !key.is_empty() && !completed.insert(key) {
                        continue;
                    }
                    if member.settings.kernel == "pi" {
                        record_usage(app, aid, &q.id, &v["message"]["usage"])?;
                    }
                    failure = openai_key::safe_error(text(&v["message"], "errorMessage"), managed_api);
                    let mut txt = message_text(&v["message"]);
                    if txt.is_empty() && v["message"].get("errorMessage").is_none() {
                        txt = std::mem::take(&mut stream);
                    }
                    stream.clear();
                    let previous = std::mem::take(&mut stale);
                    if !txt.is_empty() && !q.standalone {
                        app.edit(|w| {
                            let a = w.member_mut(aid)?;
                            let first = format!("reply:{}", q.id);
                            let mid = if a.messages.iter().any(|m| m.id == first) {
                                format!("reply:part:{}:{}", id(), q.id)
                            } else {
                                first
                            };
                            a.messages.push(Message {
                                id: mid,
                                role: "assistant".into(),
                                text: txt.clone(),
                                status_detail: failure.clone(),
                                status: if previous || a.queue.iter().any(|i| i.parent == q.id) {
                                    "outdated"
                                } else if v["message"]["errorMessage"].as_str().is_some_and(|s| !s.is_empty())
                                    || a.status == "stopping" { "interrupted" } else { "sent" }.into(),
                                at: now(),
                                reply_to: reply_to.clone(),
                                related_task_id: q.assignment.clone().unwrap_or_default(),
                                ..a.reply_envelope(q)
                            });
                            Ok(())
                        })?;
                    }
                    if !txt.is_empty() {
                        if q.standalone { body.clear(); }
                        if !body.is_empty() {
                            body.push('\n')
                        }
                        body.push_str(&txt)
                    }
                }
                "session_binding" if member.settings.kernel != "pi" => {
                    let db = app.db.lock().unwrap();
                    lifecycle::binding(&db.conn, member, &v).map_err(|e| e.to_string())?;
                }
                "usage_report" => record_usage(app, aid, &q.id, &v["usage"])?,
                "permission_mode" => {
                    let mode: model::Permission = serde_json::from_value(v["mode"].clone())
                        .map_err(|_| "内核报告了无效的权限模式")?;
                    if mode > member.permission { return Err("内核权限超过对话授权".into()); }
                    app.edit(|w| {
                        let a = w.member_mut(aid)?;
                        a.effective_permission = Some(mode);
                        a.permission_detail = text(&v, "detail");
                        Ok(())
                    })?;
                }
                "extension_ui_request" => {
                    let key = id();
                    let detail = v
                        .get("message")
                        .or(v.get("title"))
                        .and_then(Value::as_str)
                        .unwrap_or("引擎请求确认")
                        .to_string();
                    let pending = app.edit(|w| {
                        let source_identity = w.member(aid)?.identity().to_owned();
                        let task_id = q.assignment.clone().unwrap_or_default();
                        if w.member(aid)?.status != "running" || !w.approval_task_current(&task_id, q.revision) {
                            return Ok(false);
                        }
                        let method_name = text(&v, "method");
                        let task_depth = w
                            .tasks
                            .iter()
                            .find(|t| t.id == task_id)
                            .map(|t| t.event_chain_depth.min(u8::MAX as u32) as u8)
                            .unwrap_or(0);
                        let depth = q.event_chain_depth.max(task_depth);
                        w.member_mut(aid)?.approvals.push(Approval {
                            id: key.clone(),
                            task_id: task_id.clone(),
                            task_revision: q.revision,
                            method: method_name.clone(),
                            options: if member.settings.kernel == "codex" {
                                serde_json::from_value(v["options"].clone())
                                    .map_err(|_| "无效的审批选项")?
                            } else {
                                Vec::new()
                            },
                            detail,
                            status: "pending".into(),
                            event_chain_depth: depth as u32,
                            ..Default::default()
                        });
                        w.dispatch_event_internal(
                            None,
                            "approval_pending",
                            &source_identity,
                            &task_id,
                            json!({"approval_id": key, "method": method_name}),
                            &format!("approval_pending:{key}"),
                            depth,
                        );
                        Ok(true)
                    })?;
                    if pending {
                        approval_ids.insert(key, v["id"].clone());
                        app.wake_pending();
                    } else {
                        p.send(approval_reply(v["id"].clone(), "decline"))?;
                    }
                }
                "tool_execution_start" => {
                    let tool_name = text(&v, "toolName");
                    let detail = text(&v, "detail");
                    let label = format_activity(&tool_name, &detail);
                    app.update_activity(aid, label, false)?;
                }
                "agent_settled" => {
                    if v["unsent"] == true && v["aborted"] != true
                        && (q.id.starts_with("routine:") || (member.settings.kernel != "pi"
                            && q.parent.is_empty() && !failure.is_empty() && body.is_empty()))
                    {
                        submitted = false;
                        sent = false;
                        return Err(failure.clone());
                    }
                    if v["unsent"] == true && !q.parent.is_empty() {
                        sent = false;
                        return Err(failure.clone());
                    }
                    aborted = v["aborted"] == true;
                    return Ok(());
                }
                _ => {}
            }
        }
    })();
    match result {
        Err(reason) => Outcome {
            status: failure_status(member, q, submitted, sent),
            reason,
            body,
        },
        Ok(()) if aborted && continuing => Outcome {
            status: "continued",
            reason: String::new(),
            body,
        },
        Ok(()) if aborted => Outcome {
            status: "cancelled",
            reason: "执行已停止".into(),
            body,
        },
        Ok(()) if !failure.is_empty() => Outcome {
            status: "failed",
            reason: failure,
            body,
        },
        Ok(()) => Outcome {
            status: "review",
            reason: String::new(),
            body,
        },
    }
}


fn message_text(message: &Value) -> String {
    let content = &message["content"];
    content.as_str().map(String::from).unwrap_or_else(|| {
        content.as_array().into_iter().flatten()
            .filter(|x| x["type"] == "text")
            .filter_map(|x| x["text"].as_str()).collect()
    })
}

fn format_activity(tool_name: &str, detail: &str) -> String {
    let lower = tool_name.to_ascii_lowercase();
    let detail_lower = detail.to_ascii_lowercase();
    let base = if lower.contains("test") || detail_lower.contains("cargo test") || detail_lower.contains("pytest") {
        "正在运行测试"
    } else if matches!(lower.as_str(), "read" | "read_file" | "view" | "cat" | "open")
        || lower.contains("read_file")
    {
        "正在阅读文件"
    } else if matches!(lower.as_str(), "edit" | "write" | "patch" | "multiedit" | "filechange")
        || lower.contains("edit")
        || lower.contains("write")
        || lower.contains("file_change")
    {
        "正在修改代码"
    } else if matches!(lower.as_str(), "bash" | "exec" | "shell" | "terminal" | "commandexecution")
        || lower.contains("command")
    {
        "正在执行命令"
    } else if lower.contains("search") || lower.contains("grep") || lower.contains("find") || lower.contains("glob") {
        "正在搜索资料"
    } else if lower.starts_with("task_") {
        "正在协作处理任务"
    } else if !tool_name.is_empty() {
        return if detail.is_empty() {
            format!("正在调用 {tool_name}")
        } else {
            format!("正在调用 {tool_name}：{detail}")
        };
    } else {
        "正在执行操作"
    };
    if detail.is_empty() {
        base.into()
    } else {
        let short: String = detail.chars().take(80).collect();
        format!("{base}（{short}）")
    }
}

fn record_usage(app: &App, aid: &str, turn: &str, raw: &Value) -> Result<(), String> {
    app.edit(|w| {
        let usage = w.member_mut(aid)?.usage.get_mut(turn).ok_or("回合用量记录不存在")?;
        usage.report(raw);
        Ok(())
    })
}

#[cfg(test)]
mod retry_tests {
    use super::*;

    fn admit(w: &mut Workspace) -> Result<Vec<(Member, Input)>, String> {
        let (jobs, _) = reserve_turns(w, None, || Ok(()))?;
        Ok(jobs.into_iter().map(|(_, m, q)| (m, q)).collect())
    }

    fn setup() -> (Workspace, String, Member, Input) {
        let mut w = Workspace::new(std::path::Path::new("/tmp"));
        let aid = w.main.clone();
        let a = w.member_mut(&aid).unwrap();
        a.settings.name = "小满".into();
        a.settings.kernel = "codex".into();
        a.permission = model::Permission::Ask;
        a.enqueue("m".into(), "引用原文和消息".into(), "消息".into(), "user", "source".into(), None);
        let (member, q) = admit(&mut w).unwrap().pop().unwrap();
        (w, aid, member, q)
    }

    fn queued_tasks(count: usize) -> (tempfile::TempDir, Workspace) {
        let dir = tempfile::tempdir().unwrap();
        let (mut w, owner, _, _) = setup();
        w.member_mut(&owner).unwrap().settings.workspace = dir.path().to_string_lossy().into_owned();
        for i in 0..count {
            let args = json!({"title": format!("task {i}"), "goal": "check", "worktree": dir.path()});
            w.assign(&owner, &args, false, false, dir.path()).unwrap();
        }
        (dir, w)
    }

    fn permission_fixture() -> (tempfile::TempDir, App, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let (mut state, aid, _, _) = setup();
        let member = state.member_mut(&aid).unwrap();
        member.permission = model::Permission::Full;
        member.queue[0].permission_cap = Some(model::Permission::Full);
        let conn = Connection::open_in_memory().unwrap();
        storage::open(&conn, dir.path()).unwrap();
        let app = storage::test_app(dir.path(), conn, state);
        let token = id();
        app.tokens.lock().unwrap().insert(token.clone(), aid.clone());
        (dir, app, aid, token)
    }

    #[test]
    fn first_tool_request_uses_the_permission_reported_after_dispatch() {
        let (_dir, app, aid, token) = permission_fixture();
        let server = Server::http("127.0.0.1:0").unwrap();
        let endpoint = Endpoint { address: server.server_addr().to_string(), token: id() };
        let engine = Endpoint { address: endpoint.address.clone(), token };
        let call = std::thread::spawn(move || {
            call_with_timeout(&engine, "agent_create", json!({"name":"复习助手"}), Duration::from_secs(3))
        });
        let req = server.recv_timeout(Duration::from_secs(3)).unwrap().unwrap();
        let mut pending = None;
        handle_rpc(&app, &endpoint, req, |job| { pending = Some(job); Ok(()) });

        // The RPC was routed before the adapter's permission_mode event committed.
        app.edit(|w| {
            w.member_mut(&aid)?.effective_permission = Some(model::Permission::Full);
            Ok(())
        }).unwrap();
        let worker = std::thread::spawn(pending.unwrap());
        assert_eq!(call.join().unwrap().unwrap()["name"], "复习助手");
        worker.join().unwrap();
        assert!(app.db.lock().unwrap().state.members[&aid].approvals.is_empty());
    }

    #[test]
    fn stopping_turn_cannot_use_a_late_full_permission_report() {
        let (_dir, app, aid, token) = permission_fixture();
        app.edit(|w| {
            let member = w.member_mut(&aid)?;
            member.status = "stopping".into();
            member.effective_permission = Some(model::Permission::Full);
            Ok(())
        }).unwrap();
        let server = Server::http("127.0.0.1:0").unwrap();
        let desktop = Endpoint { address: server.server_addr().to_string(), token: id() };
        let engine = Endpoint { address: desktop.address.clone(), token };
        let call = std::thread::spawn(move || {
            call_with_timeout(&engine, "agent_create", json!({"name":"复习助手"}), Duration::from_secs(3))
        });
        let req = server.recv_timeout(Duration::from_secs(3)).unwrap().unwrap();
        handle_rpc(&app, &desktop, req, spawn_rpc);
        assert_eq!(call.join().unwrap().unwrap_err(), "回合已结束");
        assert_eq!(app.db.lock().unwrap().state.members.len(), 1);
    }

    #[test]
    fn configured_full_never_substitutes_for_a_live_turn_permission() {
        let (_dir, app, aid, token) = permission_fixture();
        let permission = || app.workspace_permission(&aid, &token, Duration::ZERO);
        assert_eq!(permission().unwrap_err(), "内核尚未确认本回合权限，请稍后重试");
        for mode in [model::Permission::Ask, model::Permission::Auto, model::Permission::Full] {
            app.edit(|w| { w.member_mut(&aid)?.effective_permission = Some(mode); Ok(()) }).unwrap();
            assert_eq!(permission(), Ok(mode));
        }
        app.tokens.lock().unwrap().remove(&token);
        assert_eq!(permission().unwrap_err(), "回合已结束");
        assert!(app.workspace_approvals.lock().unwrap().is_empty());
    }

    #[test]
    fn startup_rejects_the_fixed_limit_scheduler_even_with_matching_session_counts() {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open_in_memory().unwrap();
        let state = storage::open(&conn, dir.path()).unwrap();
        let app = storage::test_app(dir.path(), conn, state);
        let mut probe = app.api("snapshot", &json!({"probe": true}), None, None).unwrap();
        assert!(jelli::compatible_daemon(&probe));
        probe.as_object_mut().unwrap().remove("supports_dynamic_dispatch");
        assert!(!jelli::compatible_daemon(&probe));
        probe["daemon_protocol"] = (jelli::DAEMON_PROTOCOL + 1).into();
        assert!(!jelli::compatible_daemon(&probe));
    }

    #[test]
    fn rpc_pressure_preserves_snapshot_approval_and_stop() {
        let (dir, mut state) = queued_tasks(1);
        let (jobs, pressure) = reserve_turns::<()>(&mut state, None, || {
            Err(std::io::ErrorKind::WouldBlock.into())
        }).unwrap();
        assert!(jobs.is_empty() && pressure.is_some());
        let aid = state.main.clone();
        state.member_mut(&aid).unwrap().approvals.push(Approval {
            id: "confirm".into(), method: "confirm".into(), status: "pending".into(),
            ..Default::default()
        });
        let conn = Connection::open_in_memory().unwrap();
        storage::open(&conn, dir.path()).unwrap();
        let server = Server::http("127.0.0.1:0").unwrap();
        let endpoint = Endpoint { address: server.server_addr().to_string(), token: id() };
        let engine = Endpoint { address: endpoint.address.clone(), token: id() };
        let mut app = storage::test_app(dir.path(), conn, state);
        app.address = endpoint.address.clone();
        let (tx, controls) = mpsc::channel();
        app.controls.lock().unwrap().insert(aid.clone(), tx);
        app.tokens.lock().unwrap().insert(engine.token.clone(), aid);

        // Use the desktop wire protocol and the same listener throughout. Refuse
        // every handler allocation until the last request, including during stops.
        let serve = std::thread::spawn({
            let endpoint = endpoint.clone();
            move || {
                for i in 0..8 {
                    let req = server.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
                    handle_rpc(&app, &endpoint, req, |job| {
                        if i < 7 { Err(std::io::ErrorKind::WouldBlock.into()) } else { spawn_rpc(job) }
                    });
                }
                assert!(app.workspace_approvals.lock().unwrap().is_empty());
            }
        });
        let rpc = |target, method, args| call_with_timeout(target, method, args, Duration::from_secs(2));
        for (target, method) in [(&endpoint, "snapshot_wait"), (&endpoint, "status"),
                                 (&endpoint, "connect_agent"), (&engine, "task_start")] {
            assert_eq!(rpc(target, method, json!({})).unwrap_err(), "后台资源不足，请稍后重试");
        }
        let view = rpc(&endpoint, "snapshot", json!({})).unwrap();
        assert_eq!(view["queued_session_count"], 1);
        assert_eq!(view["approvals"].as_array().unwrap().len(), 1);
        rpc(&endpoint, "approval", json!({"id":"confirm","decision":"decline"})).unwrap();
        rpc(&endpoint, "main_stop", json!({})).unwrap();
        assert!(matches!(controls.try_recv(), Ok(Control::Approval(key, answer))
            if key == "confirm" && answer == "decline"));
        assert!(matches!(controls.try_recv(), Ok(Control::Stop(mid)) if mid == "m"));
        assert!(rpc(&endpoint, "snapshot_wait", json!({"knownSequence":u64::MAX})).unwrap().is_number());
        serve.join().unwrap();
    }

    #[test]
    fn failed_reservation_keeps_remaining_tasks_queued_and_recovers_once() {
        let (_dir, mut w) = queued_tasks(9);
        let mut attempts = 0;
        let (started, error) = reserve_turns(&mut w, None, || {
            attempts += 1;
            if attempts == 3 { Err(std::io::ErrorKind::WouldBlock.into()) } else { Ok(()) }
        }).unwrap();
        assert_eq!(attempts, 3);
        assert_eq!(started.len(), 2);
        assert_eq!(error.unwrap().kind(), std::io::ErrorKind::WouldBlock);
        let (none, error) = reserve_turns(&mut w, None, || Err::<(), _>(std::io::ErrorKind::WouldBlock.into())).unwrap();
        assert!(none.is_empty() && error.is_some());
        let queued: Vec<_> = w.tasks.iter().filter(|t| t.status == "queued").map(|t| t.id.clone()).collect();
        assert_eq!(queued.len(), 7);
        for id in &queued {
            let m = &w.members[id];
            assert!(!m.sending() && m.usage.is_empty());
            assert_eq!(m.queue[0].status, "queued");
            assert_eq!(m.activity, "系统资源不足，等待重试");
        }
        let owner = w.main.clone();
        assert!(w.stop_task(&owner, &queued[0], true).unwrap().is_none());
        let resumed = admit(&mut w).unwrap();
        assert_eq!(resumed.iter().map(|(m, _)| m.id.clone()).collect::<Vec<_>>(), queued[1..]);
        assert!(admit(&mut w).unwrap().is_empty());
    }

    #[test]
    fn configured_budget_counts_only_active_background_workers() {
        let (_dir, mut w) = queued_tasks(4);
        let (started, error) = reserve_turns(&mut w, Some(2), || Ok(())).unwrap();
        assert!(error.is_none());
        assert_eq!(started.len(), 2);
        let (blocked, _) = reserve_turns::<()>(&mut w, Some(2), || panic!("no slot")).unwrap();
        assert!(blocked.is_empty());
        let (_, m, q) = &started[0];
        w.finish(&m.id, q, "", "cancelled", "stopped");
        let (next, _) = reserve_turns(&mut w, Some(2), || Ok(())).unwrap();
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].1.id, w.tasks[2].id);
    }

    #[test]
    fn one_agent_can_start_nine_independent_sessions_in_one_pass() {
        let (_dir, mut w) = queued_tasks(9);
        assert_eq!(admit(&mut w).unwrap().len(), 9);
        assert!(admit(&mut w).unwrap().is_empty());
    }

    #[test]
    fn shared_codex_directory_allows_distinct_agents_but_not_two_turns_per_agent() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let main = w.main.clone();
        let a = w.member_mut(&main).unwrap();
        a.settings.kernel = "codex".into();
        a.settings.name = "Mushroom".into();
        a.settings.workspace = dir.path().to_string_lossy().into_owned();
        let mut b = Member::new(a.settings.clone());
        b.settings.name = "rosemary".into();
        w.members.insert(b.id.clone(), b);
        for m in w.members.values_mut() {
            for n in 0..2 {
                m.enqueue(format!("{}-{n}", m.id), "hello".into(), "hello".into(), "user", String::new(), None);
            }
        }
        let jobs = admit(&mut w).unwrap();
        assert_eq!(jobs.len(), 2);
        assert_ne!(jobs[0].0.id, jobs[1].0.id);
        assert!(admit(&mut w).unwrap().is_empty());

        w.recover();
        let mut saved = serde_json::to_value(&w).unwrap();
        let restored: Workspace = serde_json::from_value(saved.clone()).unwrap();
        let path = dir.path().canonicalize().unwrap();
        let ids = &restored.uncertain_dirs[&path];
        assert_eq!(ids.len(), 2);
        assert!(jobs.iter().all(|(_, q)| ids.contains(&q.id)));
        saved["uncertain_dirs"] = json!({ (path.to_str().unwrap()): "legacy" });
        let legacy: Workspace = serde_json::from_value(saved).unwrap();
        assert!(legacy.pending_directory_review(&main).unwrap().contains("legacy"));
    }

    #[test]
    fn disabled_channel_holds_queued_coordinator_turns() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let main = w.main.clone();
        let member = w.member_mut(&main).unwrap();
        member.settings.name = "小满".into();
        member.settings.kernel = "pi".into();
        w.channel_enabled = true;
        w.channel_send(dir.path(), &json!({"text":"请协调"})).unwrap();
        w.channel_enabled = false;
        assert!(admit(&mut w).unwrap().is_empty());
        w.channel_enabled = true;
        let jobs = admit(&mut w).unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].0.id, crate::channel::COORDINATOR);

        w.channel_commit(dir.path(), &json!({"actions":[
            {"kind":"consult", "target_id":main, "text":"现状？"}
        ]})).unwrap();
        w.finish(crate::channel::COORDINATOR, &jobs[0].1, "", "review", "");
        w.channel_enabled = false;
        assert!(admit(&mut w).unwrap().is_empty());
        w.member_mut(&main).unwrap().enqueue(
            "chat".into(), "你好".into(), "你好".into(), "user", String::new(), None,
        );
        let jobs = admit(&mut w).unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].1.id, "chat");
    }

    #[test]
    fn retry_only_applies_to_confirmed_non_delivery_of_direct_messages() {
        let (_, _, a, mut q) = setup();
        assert_eq!(failure_status(&a, &q, false, false), "not_sent");
        assert_eq!(failure_status(&a, &q, true, true), "unknown");
        assert_eq!(failure_status(&a, &q, true, false), "failed");
        q.assignment = Some("task".into());
        assert_eq!(failure_status(&a, &q, false, false), "failed");
        q.assignment = None;
        q.parent = "original".into();
        assert_eq!(failure_status(&a, &q, false, false), "unsent");
        q.id = "routine:one:123".into();
        assert_eq!(failure_status(&a, &q, false, false), "unstarted");
    }

    #[test]
    fn failed_handoff_never_crosses_a_switch_or_replays_after_uncertain_delivery() {
        for status in ["not_sent", "unknown"] {
            let (mut w, aid, actor, mut job) = setup();
            job.attach_handoff("old history".into());
            w.member_mut(&aid).unwrap().queue[0] = job.clone();
            if status == "not_sent" {
                let mut next = actor.settings.clone();
                next.kernel = "pi".into();
                w.switch_engine(&aid, &actor.settings, next).unwrap();
            }
            w.finish(&aid, &job, "", status, "failed");
            let a = &w.members[&aid];
            assert!(!a.queue.iter().any(|q| q.status == "handoff"));
            if status == "not_sent" {
                assert_eq!(a.engine_for(a.queue.first()).1, actor.session);
                assert!(a.queue[0].prompt_text().contains("old history"));
            }
        }
    }

    #[test]
    fn fresh_retry_replaces_handoff_without_truncating_or_nesting_current_input() {
        let (mut w, aid, _, mut input) = setup();
        let current = format!("引用原文和消息\n\n当前输入：\n{}", "🐟".repeat(20_000));
        let a = w.member_mut(&aid).unwrap();
        a.queue[0].text = current.clone();
        a.messages.push(Message {
            id: id(), role: "assistant".into(), status: "sent".into(),
            text: "历史示例".into(), ..Default::default()
        });
        for _ in 0..2 {
            w.finish(&aid, &input, "", "not_sent", "会话已在别处打开");
            w = serde_json::from_value(json!(w)).unwrap();
            let a = w.member_mut(&aid).unwrap();
            a.start_session(String::new());
            a.status = "idle".into();
            a.resume_input("m").unwrap();
            input = admit(&mut w).unwrap().pop().unwrap().1;
            let prompt = input.prompt_text();
            assert_eq!(prompt.matches("内核交接历史（").count(), 1);
            assert_eq!(prompt.matches("历史示例").count(), 1);
            assert!(prompt.ends_with(&current));
            assert_eq!(input.text, current);
        }
    }

    #[test]
    fn retry_preserves_quote_and_permissions_without_automatic_or_duplicate_send() {
        let (mut w, aid, _, mut input) = setup();
        w.member_mut(&aid).unwrap().permission = model::Permission::Full;
        for _ in 0..2 {
            w.finish(&aid, &input, "", "not_sent", "会话已在别处打开");
            w = serde_json::from_value(json!(w)).unwrap();
            w.recover();
            assert!(admit(&mut w).unwrap().is_empty());
            let a = w.member_mut(&aid).unwrap();
            assert_eq!(a.messages.len(), 1);
            assert_eq!(a.messages[0].status, "not_sent");
            assert_eq!(a.messages[0].status_detail, "会话已在别处打开");
            assert!(!guidance::delivered(&a.messages[0]));
            a.resume_input("m").unwrap();
            a.resume_input("m").unwrap();
            assert_eq!(a.queue.len(), 1);
            assert_eq!(a.messages[0].status, "queued");
            assert!(a.messages[0].status_detail.is_empty());
            let (actor, next) = admit(&mut w).unwrap().pop().unwrap();
            assert!(actor.permission == model::Permission::Ask);
            assert_eq!(next.id, "m");
            assert_eq!(next.text, "引用原文和消息");
            assert_eq!(actor.messages[0].reply_to, "source");
            assert!(admit(&mut w).unwrap().is_empty());
            input = next;
        }
        w.finish(&aid, &input, "收到", "review", "");
        let a = w.member_mut(&aid).unwrap();
        assert_eq!(a.messages.len(), 2);
        assert_eq!(a.messages[0].status, "sent");
        a.resume_input("m").unwrap();
        assert!(a.queue.is_empty());
    }
}
