use super::*;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Button {
    key: String,
    pub(super) aid: String,
    session: String,
    expires: u64,
    target: Target,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Target {
    Status,
    Recent,
    Turn(String),
    Task {
        id: String,
        revision: u32,
        turn: String,
        #[serde(default)]
        status: String,
    },
}

impl Bridge {
    pub(super) fn retire_actions(&mut self, w: &Workspace) {
        let now = seconds();
        self.controls.retain(|c| {
            c.expires > now
                && match &c.target {
                    Target::Turn(mid) => w.members.get(&c.aid).is_some_and(|a| {
                        a.status != "stopping"
                            && a.queue
                                .iter()
                                .any(|q| q.id == *mid && q.status == "sending")
                    }),
                    Target::Task {
                        id,
                        revision,
                        turn,
                        status,
                    } => w.tasks.iter().any(|t| {
                        t.id == *id
                            && t.requester_id == c.aid
                            && t.revision == *revision
                            && t.turn == *turn
                            && t.status == *status
                            && !progress::stopping(w, t)
                    }),
                    _ => true,
                }
        });
    }

    pub(crate) fn after_restart(&mut self) {
        for panel in self.topics.values_mut().filter_map(|t| t.progress.as_mut()) {
            panel.renew = 0;
        }
        self.controls
            .retain(|c| matches!(c.target, Target::Recent | Target::Status));
    }

    pub(super) fn button(&mut self, aid: &str, label: &str, target: Target) -> Value {
        let key = Uuid::new_v4().simple().to_string();
        self.controls.retain(|c| c.expires > seconds());
        if self.controls.len() >= 256 {
            self.controls.pop_front();
        }
        self.controls.push_back(Button {
            key: key.clone(),
            aid: aid.into(),
            session: self.topics[aid].session.clone(),
            expires: seconds() + 3600,
            target,
        });
        json!({"text":label,"callback_data":key})
    }

    fn next_offset(&self) -> i64 {
        // After a long idle period Telegram may pick a fresh random update ID.
        if seconds().saturating_sub(self.last_update) > 6 * 86400 {
            0
        } else {
            self.offset
        }
    }
}

pub(super) fn poll(app: App, generation: String, bot: Arc<dyn Bot>) {
    let mut backoff = 1;
    loop {
        let offset = {
            let db = app.db.lock().unwrap();
            let Some(b) = db
                .state
                .active_telegram()
                .filter(|b| b.generation == generation)
            else {
                return;
            };
            b.next_offset()
        };
        if app.telegram.live.lock().unwrap().stopped {
            return;
        }
        let result = bot.call("getUpdates", json!({
            "offset":offset, "limit":30, "timeout":15, "allowed_updates":["message","callback_query"]
        }))
            .and_then(|batch| {
                for update in batch.as_array().ok_or_else(local_error)? {
                    if !app.active_bridge(&generation) {
                        break;
                    }
                    receive(&app, &generation, bot.as_ref(), update)?;
                }
                Ok(())
            });
        match result {
            Ok(()) => {
                backoff = 1;
                app.report(&generation, false, "");
            }
            Err(e) => {
                if matches!(e.code, 401 | 404) {
                    app.stop_bridge(&generation, &e.message);
                    return;
                }
                app.report(&generation, false, &e.message);
                let secs = backoff
                    .max(e.retry_after)
                    .max(if e.code == 409 { 30 } else { 1 });
                thread::sleep(Duration::from_secs(secs.min(3600)));
                backoff = (backoff * 2).min(60);
            }
        }
    }
}

fn local_error() -> ApiError {
    ApiError {
        code: 0,
        retry_after: 2,
        message: "Telegram 消息处理失败，正在重试".into(),
    }
}

struct Envelope<'a> {
    user: i64,
    thread: i64,
    msg: &'a Value,
    callback: Option<&'a Value>,
}
impl<'a> Envelope<'a> {
    fn parse(update: &'a Value) -> Option<Self> {
        let callback = update.get("callback_query");
        let msg = callback.unwrap_or(update).get("message")?;
        let from = &callback.unwrap_or(msg)["from"];
        let user = from["id"].as_i64()?;
        if user <= 0
            || from["is_bot"] != false
            || msg["chat"]["type"] != "private"
            || msg["chat"]["id"] != user
            || msg.get("business_connection_id").is_some()
            || msg.get("sender_chat").is_some()
        {
            return None;
        }
        let thread = match msg.get("message_thread_id") {
            Some(t) => t.as_i64().filter(|n| *n > 0)?,
            None if msg["is_topic_message"] == true => return None,
            None => 0,
        };
        Some(Self {
            user,
            thread,
            msg,
            callback,
        })
    }

    fn route<'b>(&self, b: &'b Bridge) -> Option<&'b str> {
        if b.owner != Some(self.user) {
            return None;
        }
        let (aid, t) = b.topic(self.thread)?;
        // A callback carries the original *bot message* timestamp. The random
        // key, current owner, topic, session and expiry are checked in action().
        if self.callback.is_some() {
            return Some(aid);
        }
        let current = |m: &Value| {
            m["date"].as_u64().is_some_and(|v| v >= t.since)
                || t.first_message
                    .is_some_and(|first| m["message_id"].as_i64().is_some_and(|id| id >= first))
        };
        if !current(self.msg)
            || self
                .msg
                .get("reply_to_message")
                .is_some_and(|m| !current(m))
        {
            return None;
        }
        Some(aid)
    }
}

#[derive(Default)]
struct Effects {
    wake: bool,
    stop: Option<(String, String)>,
    answer: Option<String>,
}

pub(super) fn receive(
    app: &App,
    generation: &str,
    bot: &dyn Bot,
    update: &Value,
) -> Result<(), ApiError> {
    let _incoming = app.telegram.incoming.lock().unwrap();
    let uid = update["update_id"]
        .as_i64()
        .filter(|n| *n >= 0 && *n < i64::MAX)
        .ok_or_else(local_error)?;
    let incoming = Envelope::parse(update);
    // Bind before contacting getFile. Do not fetch data from strangers or hold
    // the workspace mutex while waiting for Telegram or decoding images.
    let route = {
        let db = app.db.lock().unwrap();
        let Some(b) = db
            .state
            .active_telegram()
            .filter(|b| b.generation == generation)
        else {
            return Ok(());
        };
        if uid < b.next_offset() {
            return Ok(());
        }
        incoming
            .as_ref()
            .and_then(|e| e.route(b))
            .map(|id| (id.to_owned(), b.topics[id].session.clone()))
    };
    if let (Some((aid, session)), Some(e)) = (&route, &incoming)
        && let Some(input) = approvals::Input::parse(e.msg, e.callback)
    {
        // Recheck the binding and consume this update in the same durable
        // edit as the answer. The desktop can win at any time until then.
        let consume = |w: &mut Workspace| -> Result<(), String> {
            let b = w.telegram.as_mut().ok_or("已断开")?;
            if b.generation != generation
                || uid < b.next_offset()
                || e.route(b) != Some(aid)
                || b.topics[aid].session != *session
                || !w
                    .members
                    .get(aid)
                    .is_some_and(|a| accessible(a) && a.session == *session)
            {
                return Err("请求已失效".into());
            }
            b.offset = uid + 1;
            b.last_update = seconds();
            Ok(())
        };
        let message = match input.apply(app, aid, consume) {
            Ok(message) => message,
            Err(_) => {
                let expired = "请求已处理或已失效，请发送 /status 查看进度";
                app.edit(|w| {
                    if consume(w).is_ok() && e.callback.is_none() {
                        w.telegram.as_mut().unwrap().say(aid, expired.into());
                    }
                    Ok(())
                })
                .map_err(|_| local_error())?;
                expired
            }
        };
        if let Some(id) = update["callback_query"]["id"].as_str() {
            let _ = bot.call(
                "answerCallbackQuery",
                json!({"callback_query_id":id,"text":message}),
            );
        }
        return Ok(());
    }
    let media = if let (Some(_), Some(e)) = (&route, &incoming)
        && e.callback.is_none()
    {
        match media::import(bot, &app.root, e.msg, generation, uid) {
            Err(err) if err.code == 0 || err.code == 429 || err.code >= 500 => return Err(err),
            other => other,
        }
    } else {
        Ok(None)
    };
    let mut fx = Effects::default();
    // Pin current senders through commit without nesting the dispatcher and
    // workspace locks, even if a retry later reuses the original input id.
    let controls = incoming
        .as_ref()
        .and_then(|e| e.callback)
        .map(|_| app.controls.lock().unwrap().clone());
    // Enqueue, record the consumed update and invalidate single-use actions in
    // one SQLite commit. A failed commit does not advance Telegram's offset.
    app.edit(|w| {
        let Some(mut b) = w.telegram.take() else {
            return Ok(());
        };
        if b.generation == generation && uid >= b.next_offset() {
            b.offset = uid + 1;
            b.last_update = seconds();
            if let Some(e) = &incoming {
                if b.owner.is_none() {
                    let live = app.telegram.live.lock().unwrap();
                    let message = text(e.msg, "text");
                    let code = message
                        .trim()
                        .strip_prefix("/start ")
                        .unwrap_or(message.trim());
                    if e.callback.is_none()
                        && e.thread == 0
                        && e.msg.get("forward_origin").is_none()
                        && live.generation == generation
                        && !live.code.is_empty()
                        && live.expires > seconds()
                        && code == live.code
                    {
                        b.owner = Some(e.user);
                        b.desktop_permissions = true;
                    }
                } else if let Some((aid, session)) = route
                    && e.route(&b) == Some(aid.as_str())
                    && b.topics[&aid].session == session
                    && w.members
                        .get(&aid)
                        .is_some_and(|a| accessible(a) && a.session == session)
                {
                    if let Some(cb) = e.callback {
                        let message = action(w, &mut b, &aid, &text(cb, "data"), &mut fx);
                        fx.answer = Some(message.into());
                    } else {
                        submit(w, &mut b, &aid, e.msg, uid, media, &mut fx);
                    }
                }
            }
        }
        w.telegram = Some(b);
        Ok(())
    })
    .map_err(|_| local_error())?;
    if let Some((aid, mid)) = fx.stop
        && !controls
            .as_ref()
            .and_then(|map| map.get(&aid))
            .is_some_and(|tx| tx.send(runtime::Control::Stop(mid)).is_ok())
    {
        fx.answer = Some("回合已结束，请刷新进度".into());
    }
    drop(controls);
    if fx.wake {
        app.wake_pending()
    }
    if let Some(id) = update["callback_query"]["id"].as_str() {
        let answer = fx.answer.unwrap_or_else(|| "此操作已失效".into());
        let _ = bot.call(
            "answerCallbackQuery",
            json!({"callback_query_id":id,"text":answer}),
        );
    }
    Ok(())
}

fn action(
    w: &mut Workspace,
    b: &mut Bridge,
    aid: &str,
    key: &str,
    fx: &mut Effects,
) -> &'static str {
    let Some(index) = b.controls.iter().position(|c| {
        c.key == key && c.aid == aid && c.session == w.members[aid].session && c.expires > seconds()
    }) else {
        return "按钮已过期，请发送 /status";
    };
    match b.controls[index].target.clone() {
        Target::Recent => {
            b.recent(w, aid);
            return "已请求最近对话";
        }
        Target::Status => {
            // Leave the open approval in place. /status explicitly retrieves
            // missing or expired reminders.
            return if b.progress(w, aid) {
                "正在更新进度"
            } else {
                "已是最新进度"
            };
        }
        Target::Turn(mid) => {
            b.controls.remove(index);
            let a = &w.members[aid];
            if !a.queue.iter().any(|q| {
                q.id == mid
                    && q.status == "sending"
                    && q.assignment.is_none()
                    && a.engine_for(Some(q)).1 == a.session
            }) {
                return "这轮对话已结束";
            }
            // Do not call main_stop: it intentionally clears queued desktop inputs.
            w.members.get_mut(aid).unwrap().begin_stop(&mid);
            fx.stop = Some((aid.into(), mid));
        }
        Target::Task {
            id,
            revision,
            turn,
            status,
        } => {
            b.controls.remove(index);
            if !w.tasks.iter().any(|t| {
                t.id == id
                    && t.requester_id == aid
                    && t.revision == revision
                    && t.turn == turn
                    && t.status == status
                    && matches!(&*t.status, "running" | "queued" | "waiting")
            }) {
                return "任务已变化，请刷新进度";
            }
            match w.stop_task(aid, &id, true) {
                Ok(stop) => fx.stop = stop,
                Err(_) => return "任务已结束",
            }
        }
    }
    fx.wake = true;
    "已请求停止"
}

fn submit(
    w: &mut Workspace,
    b: &mut Bridge,
    aid: &str,
    msg: &Value,
    uid: i64,
    media: Result<Option<PathBuf>, ApiError>,
    fx: &mut Effects,
) {
    let image = match media {
        Ok(image) => image,
        Err(error) => {
            b.say(aid, error.message);
            return;
        }
    };
    let input = msg["text"]
        .as_str()
        .or_else(|| msg["caption"].as_str())
        .unwrap_or("")
        .trim();
    if image.is_none() {
        match input {
            "/recent" => return b.recent(w, aid),
            "/status" => {
                b.remind(aid);
                if let Some(panel) = b.topics.get_mut(aid).and_then(|t| t.progress.as_mut()) {
                    panel.renew = 0;
                }
                b.progress(w, aid);
                return;
            }
            "/start" | "/help" => return b.welcome(aid),
            "" => {
                if msg.get("document").is_some()
                    || msg.get("video").is_some()
                    || msg.get("voice").is_some()
                {
                    b.say(aid, "请发送文字或图片".into())
                }
                return;
            }
            _ if input.starts_with('/') => {
                b.say(aid, "可用命令 /recent · /status · /help".into());
                return;
            }
            _ => {}
        }
    }
    let a = w.members.get_mut(aid).unwrap();
    let mid = format!("tg:{}:{uid}", b.generation);
    if a.messages.iter().any(|m| m.id == mid) {
        return;
    }
    // Only an imported file can become a picker entry. Treat remote prose as
    // prose even when it resembles the desktop's legacy attachment syntax.
    let mut body = input.to_owned();
    let mut content = None;
    if let Some(path) = image {
        let prompt = if input.is_empty() {
            "请查看这张图片"
        } else {
            input
        };
        let name = path.file_name().unwrap().to_string_lossy();
        let data = json!({"files":[{"id":path,"name":name,"kind":"image","size":path.metadata().map_or(0,|m|m.len()),"path":path}]});
        body = format!("{prompt}\n\n- `{}`", path.display());
        content = Some(Presentation {
            id: id(),
            kind: "files".into(),
            version: 1,
            agent_id: aid.into(),
            session: a.session.clone(),
            data: data.to_string(),
        });
    }
    // A topic always addresses the original conversation, even if this agent
    // owns exactly one background task. Never implicitly answer an approval.
    a.enqueue_chat(
        mid.clone(),
        body.clone(),
        body,
        String::new(),
        model::SendMode::Steer,
    );
    if let Some(content) = content {
        a.messages.by_id_mut(&mid).unwrap().content.push(content)
    }
    fx.wake = true;
}
