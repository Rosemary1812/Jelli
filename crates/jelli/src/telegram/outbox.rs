use super::*;
use inbox::Target;
use std::collections::HashSet;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Delivery {
    key: String,
    pub(super) aid: String,
    session: String,
    body: Body,
}
#[derive(Clone, Serialize, Deserialize)]
enum Body {
    Text {
        text: String,
        keyboard: Vec<Vec<Value>>,
    },
    Image(media::Output),
    Closed {
        message: i64,
        text: String,
    },
}

// Reuse Telegram's plain text mode. Never render remote Markdown as bot
// commands, pass through local file links, or expose download credentials.
fn visible(text: &str) -> String {
    text.lines()
        .map(|line| {
            if line.contains("api.telegram.org/")
                || line.contains("file://")
                || line.contains(":\\")
                || line.contains("/Users/")
                || line.contains("/home/")
                || line.contains("/private/")
                || line.contains("/tmp/")
                || line.contains("/attachments/")
                || line.contains("/presentations/")
            {
                "（本地内容请在电脑上查看）"
            } else {
                line
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn chat_item(m: &Message) -> bool {
    !exchange::private(m)
        && Member::in_chat(m)
        && matches!(&*m.role, "user" | "assistant")
        && m.related_task_id.is_empty()
        && !m.id.starts_with("ui-event-")
        && !m.id.starts_with("question:")
        && !m.reply_to.starts_with("question:")
}

impl Bridge {
    fn queue(&mut self, aid: &str, body: Body) {
        let Some(t) = self.topics.get(aid).filter(|t| !t.paused || t.retry) else {
            return;
        };
        self.pending.push_back(Delivery {
            key: id(),
            aid: aid.to_owned(),
            session: t.session.clone(),
            body,
        });
    }

    pub(super) fn close_card(&mut self, aid: &str, message: i64, text: &str) {
        self.queue(
            aid,
            Body::Closed {
                message,
                text: text.to_owned(),
            },
        );
    }

    fn message(&mut self, aid: &str, value: &str, keyboard: Vec<Vec<Value>>) {
        let mut rest = value.trim();
        if rest.is_empty() {
            return;
        }
        while let Some((pos, _)) = rest.char_indices().nth(3900) {
            let split = rest[..pos].rfind('\n').filter(|n| *n > 1600).unwrap_or(pos);
            self.queue(
                aid,
                Body::Text {
                    text: rest[..split].into(),
                    keyboard: vec![],
                },
            );
            rest = rest[split..].trim_start();
        }
        if !rest.is_empty() {
            self.queue(
                aid,
                Body::Text {
                    text: rest.to_owned(),
                    keyboard,
                },
            )
        }
    }
    pub(super) fn say(&mut self, aid: &str, value: String) {
        self.message(aid, &value, vec![])
    }
    pub(super) fn welcome(&mut self, aid: &str) {
        let t = &self.topics[aid];
        let kind = if t.thread == Some(0) {
            "主助手"
        } else {
            "助手"
        };
        let label = format!(
            "{} · {kind} {} · 会话 {}\n直接发文字或截图，继续电脑上的对话。",
            device(),
            t.name,
            t.session.chars().take(8).collect::<String>()
        );
        let kb = vec![
            self.button(aid, "最近对话", Target::Recent),
            self.button(aid, "查看进度", Target::Status),
        ];
        self.message(aid, &label, vec![kb]);
    }
    pub(super) fn recent(&mut self, w: &Workspace, aid: &str) {
        let a = &w.members[aid];
        let mut last: Vec<_> = a
            .session_messages()
            .rev()
            .filter(|m| {
                chat_item(m)
                    && (m.status == "sent"
                        || (m.role == "user"
                            && m.status == "sending"
                            && a.running_engine().1 == a.session))
            })
            .filter_map(|m| {
                let value = model::chat_text(m).trim();
                let value = if value.is_empty() && !m.content.is_empty() {
                    "[附件]"
                } else {
                    value
                };
                if value.is_empty() {
                    return None;
                }
                let who = if m.role == "user" {
                    "你"
                } else {
                    &self.topics[aid].name
                };
                let mut snippet: String = visible(value).chars().take(550).collect();
                if value.chars().count() > 550 {
                    snippet.push('…')
                }
                Some(format!("{who} · {snippet}"))
            })
            .take(6)
            .collect();
        last.reverse();
        let message = if last.is_empty() {
            "还没有已完成的对话".into()
        } else {
            last.join("\n\n")
        };
        self.say(aid, message)
    }
    pub(super) fn progress(&mut self, w: &Workspace, aid: &str) {
        let a = &w.members[aid];
        let mut kb = vec![vec![
            self.button(aid, "刷新进度", Target::Status),
            self.button(aid, "最近对话", Target::Recent),
        ]];
        let active = a.queue.iter().find(|q| {
            q.status == "sending"
                && q.assignment.is_none()
                && a.engine_for(Some(q)).1 == a.session
                && a.exchange_sender(q).is_none()
        });
        let state = if self.waiting(w, aid) {
            "等待你确认"
        } else if a.status == "stopping" {
            "正在停止"
        } else if active.is_some() {
            "正在工作"
        } else if a
            .queue
            .iter()
            .any(|q| q.status == "queued" && a.engine_for(Some(q)).1 == a.session)
        {
            "正在排队"
        } else if a.status == "error" {
            "执行异常，请在电脑上查看"
        } else {
            "空闲"
        };
        if let Some(q) = active {
            kb.push(vec![self.button(
                aid,
                "停止本轮",
                Target::Turn(q.id.clone()),
            )]);
        }
        let mut lines = vec![format!("{} · {} · {state}", device(), a.settings.name)];
        for (i, t) in w
            .tasks
            .iter()
            .filter(|t| {
                t.requester_id == aid && matches!(&*t.status, "running" | "queued" | "waiting")
            })
            .take(20)
            .enumerate()
        {
            let state = match &*t.status {
                "waiting" => "等待中",
                "queued" => "排队中",
                _ => "运行中",
            };
            lines.push(format!(
                "{}. {} · {state}",
                i + 1,
                visible(&t.title).chars().take(100).collect::<String>()
            ));
            kb.push(vec![self.button(
                aid,
                &format!("停止任务 {}", i + 1),
                Target::Task {
                    id: t.id.clone(),
                    revision: t.revision,
                    turn: t.turn.clone(),
                    status: t.status.clone(),
                },
            )]);
        }
        self.message(aid, &lines.join("\n"), kb)
    }

    fn reconcile(&mut self, w: &Workspace) {
        let gone: Vec<_> = self
            .topics
            .keys()
            .filter(|aid| !w.members.get(*aid).is_some_and(accessible))
            .cloned()
            .collect();
        for aid in gone {
            self.invalidate(&aid);
            self.topics.remove(&aid);
        }
        for (aid, a) in w.members.iter().filter(|(_, a)| accessible(a)) {
            let main = *aid == w.main;
            if let Some(t) = self.topics.get_mut(aid) {
                if main {
                    t.name.clone_from(&a.settings.name);
                }
                let changed = (t.thread == Some(0)) != main;
                if changed {
                    t.thread = main.then_some(0);
                }
                if changed || t.session != a.session {
                    t.paused = true;
                    t.retry = false;
                    if t.session != a.session {
                        t.first_message = None;
                        t.session.clone_from(&a.session);
                    }
                    self.invalidate(aid);
                }
            } else {
                self.topics.insert(
                    aid.clone(),
                    Topic {
                        name: a.settings.name.clone(),
                        session: a.session.clone(),
                        thread: main.then_some(0),
                        since: seconds(),
                        paused: false,
                        retry: false,
                        first_message: None,
                    },
                );
                self.welcome(aid);
                if a.sending()
                    || a.approvals.iter().any(|p| p.status == "pending")
                    || w.tasks.iter().any(|t| {
                        t.requester_id == *aid
                            && matches!(&*t.status, "running" | "queued" | "waiting")
                    })
                {
                    self.progress(w, aid)
                }
            }
        }
    }
}

// Called inside the same transaction as desktop edits. No filesystem access
// or Telegram requests here: a crash cannot separate the reply from its outbox.
pub(crate) fn record(before: &Workspace, after: &mut Workspace) {
    let Some(mut b) = after.telegram.take() else {
        return;
    };
    if b.owner.is_some() {
        b.retire_actions(after);
        b.reconcile(after);
        if before
            .telegram
            .as_ref()
            .is_some_and(|old| old.owner == b.owner && old.generation == b.generation)
        {
            changes(&mut b, before, after);
        }
        b.sync_cards(after);
    }
    after.telegram = Some(b);
}

fn changes(b: &mut Bridge, before: &Workspace, w: &Workspace) {
    let mut delivered = HashSet::new();
    for (aid, a) in &w.members {
        let old = before.members.get(aid);
        let subscribed = b
            .topics
            .get(aid)
            .is_some_and(|t| (!t.paused || t.retry) && t.session == a.session);
        let task = w.tasks.iter().find(|t| t.id == *aid);
        let target = if subscribed {
            Some(aid.as_str())
        } else {
            task.map(|t| t.requester_id.as_str())
        };
        let Some(target) =
            target.filter(|t| b.topics.get(*t).is_some_and(|t| !t.paused || t.retry))
        else {
            continue;
        };
        // finish() removes the running input. Its durable binding in the
        // pre-commit snapshot is the authority, even after a default switch.
        let executed = old.filter(|o| o.sending()).unwrap_or(a).running_engine().1;
        if subscribed && executed != a.session {
            continue;
        }
        let live = |a: &Member| {
            a.queue
                .iter()
                .find(|q| {
                    q.status == "sending"
                        && q.assignment.is_none()
                        && a.engine_for(Some(q)).1 == a.session
                        && a.exchange_sender(q).is_none()
                })
                .map(|q| q.id.clone())
        };
        if subscribed
            && let Some(mid) = live(a)
            && old.and_then(live).as_ref() != Some(&mid)
        {
            b.progress(w, target);
        }
        for (i, m) in a.messages.candidates(old.map(|o| &o.messages)) {
            let prev = old.and_then(|o| o.messages.get(i)).filter(|x| x.id == m.id);
            if prev.is_some_and(|p| p.status == m.status)
                || exchange::private(m)
                || !Member::in_chat(m)
                || (subscribed
                    && m.content
                        .iter()
                        .any(|g| !g.session.is_empty() && g.session != a.session))
            {
                continue;
            }
            // A quoted answer records the user's decision. Its separate
            // continuation has not completed yet.
            if m.role == "user"
                && subscribed
                && m.related_task_id.is_empty()
                && !m.reply_to.starts_with("question:")
            {
                let status = match &*m.status {
                    "failed" | "not_sent" | "interrupted" => Some("本轮未完成，请在电脑上查看。"),
                    "cancelled" => Some("本轮已停止。"),
                    "sent"
                        if !a.messages.iter().rev().any(|reply| {
                            reply.id.strip_prefix("reply:") == Some(&m.id) && reply.status == "sent"
                        }) =>
                    {
                        Some("本轮已完成。")
                    }
                    _ => None,
                };
                if let Some(label) = status {
                    b.say(target, label.into())
                }
                continue;
            }
            if m.role != "assistant" || m.status != "sent" {
                continue;
            }
            let direct = subscribed && chat_item(m);
            // Delegations can surface twice (worker and owner's library).
            // Forward only their explicit deliverables to the requesting agent.
            let destination = if direct {
                target
            } else {
                let Some(t) = w.tasks.iter().find(|t| {
                    t.id == m.related_task_id
                        && w.executor(t) == aid
                        && (!t.handoff || t.assignee_id == t.requester_id)
                }) else {
                    continue;
                };
                t.requester_id.as_str()
            };
            if direct {
                let value = visible(model::chat_text(m));
                if !value.trim().is_empty() {
                    b.say(target, value)
                }
            }
            for group in &m.content {
                if group.session != executed || !delivered.insert(group.id.clone()) {
                    continue;
                }
                let Ok(data) = serde_json::from_str::<Value>(&group.data) else {
                    continue;
                };
                if !direct
                    && group.kind == "pull_request"
                    && let Some(url) = data["url"]
                        .as_str()
                        .filter(|s| s.starts_with("https://github.com/"))
                {
                    b.say(destination, url.to_owned());
                }
                if let Some(items) = data["files"].as_array() {
                    for item in items {
                        if let Some(output) = media::Output::from_file(group, item) {
                            b.queue(destination, Body::Image(output))
                        }
                    }
                }
            }
        }
    }
    for (i, t) in w.tasks.iter().enumerate() {
        if !b
            .topics
            .get(&t.requester_id)
            .is_some_and(|t| !t.paused || t.retry)
            || before
                .tasks
                .get(i)
                .is_some_and(|p| p.id == t.id && p.revision == t.revision && p.status == t.status)
        {
            continue;
        }
        let title: String = visible(&t.title).chars().take(100).collect();
        match &*t.status {
            "running" | "waiting" => b.progress(w, &t.requester_id),
            "completed" | "review" => b.say(&t.requester_id, format!("任务已交付 · {title}")),
            "failed" | "unknown" | "cancelled" => b.say(
                &t.requester_id,
                format!("任务未完成 · {title}，请在电脑上查看。"),
            ),
            _ => {}
        }
    }
}

enum Job {
    Card(approvals::Publication),
    Topic(String, String, Option<i64>),
    Publish(Delivery, i64),
}
impl Bridge {
    fn job(&self, w: &Workspace) -> Option<(i64, Job)> {
        let user = self.owner?;
        for p in &self.pending {
            if let Some(t) = self.topics.get(&p.aid)
                && !t.paused
                && t.session == p.session
                && let Some(thread) = t.thread
            {
                return Some((user, Job::Publish(p.clone(), thread)));
            }
        }
        if let Some(view) = self.publication(w) {
            return Some((user, Job::Card(view)));
        }
        for (aid, t) in &self.topics {
            if t.paused || t.thread == Some(0) {
                continue;
            }
            let name = &w.members[aid].settings.name;
            if t.thread.is_none() || &t.name != name {
                return Some((user, Job::Topic(aid.clone(), name.clone(), t.thread)));
            }
        }
        None
    }
}

fn publish(bot: &dyn Bot, user: i64, job: &Job, root: &std::path::Path) -> Result<Value, ApiError> {
    let mut args = json!({"chat_id":user});
    match job {
        Job::Card(view) => {
            args["text"] = json!(view.text);
            args["link_preview_options"] = json!({"is_disabled":true});
            args["reply_markup"] = json!({"inline_keyboard":view.keyboard});
            if let Some(message) = view.message {
                args["message_id"] = json!(message);
                bot.call("editMessageText", args)
            } else {
                args["protect_content"] = json!(true);
                if view.thread != 0 {
                    args["message_thread_id"] = json!(view.thread)
                }
                bot.call("sendMessage", args)
            }
        }
        Job::Topic(_, name, existing) => {
            args["name"] = json!(name.chars().take(128).collect::<String>());
            if let Some(thread) = existing {
                args["message_thread_id"] = json!(thread);
                bot.call("editForumTopic", args)
            } else {
                bot.call("createForumTopic", args)
            }
        }
        Job::Publish(p, thread) => {
            if *thread != 0 {
                args["message_thread_id"] = json!(thread)
            }
            match &p.body {
                Body::Text { text, keyboard } => {
                    args["text"] = json!(text);
                    args["link_preview_options"] = json!({"is_disabled":true});
                    if !keyboard.is_empty() {
                        args["reply_markup"] = json!({"inline_keyboard":keyboard})
                    }
                    bot.call("sendMessage", args)
                }
                Body::Closed { message, text } => bot.call("editMessageText", json!({
                    "chat_id":user, "message_id":message, "text":text,
                    "reply_markup":{"inline_keyboard":[]}, "link_preview_options":{"is_disabled":true}
                })),
                Body::Image(output) => output.send(bot, root, args),
            }
        }
    }
}

pub(super) fn deliver(app: &App, generation: &str, bot: &dyn Bot) -> Result<bool, ApiError> {
    let _transfer = app.telegram.delivery.lock().unwrap();
    let Some((user, job)) = ({
        let db = app.db.lock().unwrap();
        db.state
            .telegram
            .as_ref()
            .filter(|b| b.generation == generation)
            .and_then(|b| b.job(&db.state))
    }) else {
        return Ok(false);
    };
    let response = publish(bot, user, &job, &app.root);
    if let Err(e) = &response
        && e.code != 400
        && e.code != 413
    {
        return Err(e.clone());
    }
    app.edit(|w| {
        let Some(b) = w
            .telegram
            .as_mut()
            .filter(|b| b.generation == generation && b.owner == Some(user))
        else {
            return Ok(());
        };
        match job {
            Job::Card(view) => b.published(view, &response),
            Job::Topic(aid, name, existing) => {
                let Some(t) = b
                    .topics
                    .get_mut(&aid)
                    .filter(|t| t.thread == existing && !t.paused)
                else {
                    return Ok(());
                };
                let thread = existing.or_else(|| {
                    response
                        .as_ref()
                        .ok()?
                        .get("message_thread_id")?
                        .as_i64()
                        .filter(|n| *n > 0)
                });
                if response.is_err() || thread.is_none() {
                    t.paused = true;
                    t.retry = true;
                    if response.as_ref().is_err_and(ApiError::topic_missing) {
                        t.thread = None;
                    }
                } else {
                    t.thread = thread;
                    t.name = name
                }
            }
            Job::Publish(p, thread) => {
                let Some(i) = b.pending.iter().position(|v| v.key == p.key) else {
                    return Ok(());
                };
                match &response {
                    Ok(message) => {
                        if let Some(t) = b.topics.get_mut(&p.aid)
                            && t.first_message.is_none()
                        {
                            t.first_message = message["message_id"].as_i64().filter(|id| *id > 0);
                        }
                        b.pending.remove(i);
                    }
                    Err(_) if matches!(p.body, Body::Closed { .. }) => {
                        // A missing or already updated card must not pause chat.
                        b.pending.remove(i);
                    }
                    Err(e) if !e.topic_missing() && matches!(p.body, Body::Image(_)) => {
                        b.pending[i].body = Body::Text {
                            text: "结果图片发送失败，请在电脑上查看。".into(),
                            keyboard: vec![],
                        };
                    }
                    Err(e) => {
                        // Retain the message for an explicit repair. Never
                        // fall back to General when an independent topic dies.
                        if let Some(t) = b.topics.get_mut(&p.aid) {
                            t.paused = true;
                            t.retry = true;
                            if thread != 0 && e.topic_missing() {
                                t.thread = None;
                                t.first_message = None;
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    })
    .map_err(|_| ApiError {
        code: 0,
        retry_after: 2,
        message: "保存 Telegram 发送记录失败".into(),
    })?;
    response.map(|_| true)
}

pub(super) fn send(app: App, generation: String, bot: Arc<dyn Bot>) {
    let mut delay = 2;
    while app.active_bridge(&generation) {
        if app.telegram.live.lock().unwrap().stopped {
            return;
        }
        match deliver(&app, &generation, bot.as_ref()) {
            Ok(true) => {
                app.report(&generation, true, "");
                delay = 2;
                thread::sleep(Duration::from_millis(1050));
            }
            Ok(false) => {
                let db = app.db.lock().unwrap();
                let _guard = app
                    .changes
                    .wait_timeout(db, Duration::from_secs(5))
                    .unwrap();
            }
            Err(e) => {
                if e.code == 401 {
                    app.stop_bridge(&generation, &e.message);
                    return;
                }
                app.report(&generation, true, &e.message);
                thread::sleep(Duration::from_secs(delay.max(e.retry_after).min(3600)));
                delay = (delay * 2).min(60);
            }
        }
    }
}
