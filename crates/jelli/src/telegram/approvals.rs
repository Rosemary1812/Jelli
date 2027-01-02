//! Approval messages are projections of the desktop's pending requests. Never
//! accept a decision from chat text, an index in the queue, or a Telegram id alone.
use super::*;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Request {
    member: String,
    id: String,
    revision: u32,
}

impl Request {
    fn get<'a>(&self, w: &'a Workspace) -> Option<&'a Approval> {
        w.members
            .get(&self.member)?
            .approvals
            .iter()
            .find(|p| p.id == self.id)
    }
    fn current(&self, w: &Workspace, aid: &str) -> bool {
        let Some(p) = self.get(w) else { return false };
        let m = &w.members[&self.member];
        if m.identity() != aid || p.status != "pending" {
            return false;
        }
        if p.task_id.is_empty() {
            return m.id != aid || m.running_engine().1 == m.session;
        }
        w.approval_task_current(&p.task_id, self.revision)
            && (p.task_revision == 0 || p.task_revision == self.revision)
    }
}

fn pending(w: &Workspace, aid: &str) -> Vec<Request> {
    w.members
        .values()
        .filter(|m| m.identity() == aid)
        .flat_map(|m| {
            m.approvals
                .iter()
                .filter(|p| p.status == "pending")
                .map(|p| {
                    let revision = w
                        .tasks
                        .iter()
                        .find(|t| t.id == p.task_id)
                        .map_or(0, |t| t.revision);
                    Request {
                        member: m.id.clone(),
                        id: p.id.clone(),
                        revision,
                    }
                })
        })
        .filter(|r| r.current(w, aid))
        .collect()
}

#[derive(Clone, Serialize, Deserialize)]
enum Action {
    Show(usize),
    Once,
    Session,
    Deny,
    Answer(usize),
    Reply,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Card {
    pub(super) aid: String,
    question: bool,
    queue: Vec<Request>,
    done: usize,
    message: Option<i64>,
    page: Option<usize>,
    // Redraws revoke the previous buttons before a delivery starts. The next
    // buttons only become valid once Telegram acknowledges that exact view.
    version: String,
    expires: u64,
    actions: BTreeMap<String, Action>,
}

impl Card {
    // Keep the question marker after editing. A late quoted answer to a
    // completed request must never become an instruction for a new turn.
    fn receipt(&self, text: &str) -> String {
        if self.question {
            format!("任务请示 · {text}")
        } else {
            text.to_owned()
        }
    }

    fn redraw(&mut self, page: Option<usize>) {
        self.page = page;
        self.version = id();
        self.expires = 0;
        self.actions.clear();
    }
}

fn closed(p: Option<&Approval>) -> &'static str {
    match p.map(|p| p.status.as_str()) {
        Some("accept" | "accepted") => "已允许一次",
        Some("acceptForSession") => "已允许本会话",
        Some("decline" | "declined") if p.is_some_and(cancel_only) => "已取消",
        Some("decline" | "declined") => "已拒绝",
        Some("answered") => "已回答",
        _ => "请求已失效",
    }
}

fn has(p: &Approval, option: &str) -> bool {
    p.options.iter().any(|v| v == option)
}
fn cancel_only(p: &Approval) -> bool {
    has(p, "cancel") && !has(p, "decline")
}

impl Bridge {
    pub(super) fn waiting(&self, w: &Workspace, aid: &str) -> bool {
        !pending(w, aid).is_empty()
    }
    pub(super) fn remind(&mut self, aid: &str) {
        let mut old = Vec::new();
        for card in self.cards.values_mut().filter(|c| c.aid == aid) {
            if let Some(message) = card.message.take() {
                old.push((message, card.receipt("请使用最新的确认消息")));
            }
            card.redraw(None);
        }
        for (message, text) in old {
            self.close_card(aid, message, &text);
        }
    }

    pub(super) fn sync_cards(&mut self, w: &Workspace) {
        // Questions live in chat on desktop. They must never hide a time-limited
        // permission request, even when the user leaves a question unanswered.
        let mut previous = std::mem::take(&mut self.cards);
        let mut receipts = Vec::new();
        for (aid, topic) in &self.topics {
            if topic.paused && !topic.retry {
                continue;
            }
            let mut approvals = Vec::new();
            for request in pending(w, aid) {
                if request.get(w).is_some_and(|p| p.method == "task_question") {
                    let key = format!("question:{}", request.id);
                    let card = previous
                        .remove(&key)
                        .filter(|c| c.aid == *aid && c.queue.first() == Some(&request))
                        .unwrap_or_else(|| Card {
                            aid: aid.clone(),
                            question: true,
                            queue: vec![request],
                            version: id(),
                            ..Default::default()
                        });
                    self.cards.insert(key, card);
                } else {
                    approvals.push(request);
                }
            }
            if approvals.is_empty() {
                continue;
            }
            let mut card = previous.remove(aid).unwrap_or_else(|| Card {
                aid: aid.clone(),
                ..Default::default()
            });
            // Preserve arrival order across different workers, even if a later
            // request is inserted before the visible one in a desktop snapshot.
            let old = card.queue.first().cloned();
            let total = card.queue.len();
            card.queue.retain(|r| {
                if let Some(i) = approvals.iter().position(|item| item == r) {
                    approvals.remove(i);
                    true
                } else {
                    false
                }
            });
            let completed = total - card.queue.len();
            let added = approvals.len();
            card.done = if card.queue.is_empty() {
                0
            } else {
                card.done + completed
            };
            card.queue.extend(approvals);
            if old.as_ref() != card.queue.first() {
                if let Some(message) = card.message.take() {
                    receipts.push((
                        aid.clone(),
                        message,
                        closed(old.as_ref().and_then(|r| r.get(w))),
                    ));
                }
                card.redraw(None);
            } else if completed + added > 0 {
                card.redraw(card.page);
            }
            self.cards.insert(aid.clone(), card);
        }
        for (aid, message, result) in receipts {
            self.close_card(&aid, message, result);
        }
        for old in previous.into_values() {
            if let Some(message) = old.message {
                let result = closed(old.queue.first().and_then(|r| r.get(w)));
                self.close_card(&old.aid, message, &old.receipt(result));
            }
        }
    }
}

// Match the desktop command view, including its fail-closed treatment of
// extra permissions and unknown network scopes. Other requests keep all text.
fn details(p: &Approval) -> (String, Option<bool>) {
    const EXEC: &str = "item/commandExecution/requestApproval";
    if p.method == EXEC {
        return (p.detail.clone(), Some(false));
    }
    let parsed = p
        .detail
        .split_once('\n')
        .filter(|(title, _)| *title == EXEC && p.method == "confirm")
        .and_then(|(_, data)| serde_json::from_str::<Value>(data).ok());
    if let Some(data) = parsed {
        let net = &data["networkApprovalContext"];
        let host = text(net, "host");
        let command = text(&data, "command");
        let protocol = &net["protocol"];
        let environment = &data["environmentId"];
        if data["additionalPermissions"].is_null()
            && (data["kind"].is_null() || data["kind"] == "command")
            && (protocol.is_null() || protocol.is_string())
            && (environment.is_null() || environment.is_string())
            && (if net.is_null() {
                !command.trim().is_empty()
            } else {
                !host.trim().is_empty()
            })
        {
            let mut lines = Vec::new();
            if let Some(env) = environment.as_str().filter(|e| !e.is_empty()) {
                lines.push(format!("执行环境 · {env}"));
            }
            if !host.is_empty() {
                lines.push(match protocol.as_str().filter(|p| !p.is_empty()) {
                    Some(proto) => format!("{proto}://{host}"),
                    None => host.clone(),
                });
            }
            for line in [command, text(&data, "reason"), text(&data, "cwd")] {
                if !line.is_empty() {
                    lines.push(line);
                }
            }
            return (lines.join("\n"), Some(!host.is_empty()));
        }
    }
    (p.detail.clone(), None)
}

pub(super) struct Publication {
    key: String,
    pub aid: String,
    pub thread: i64,
    pub message: Option<i64>,
    pub text: String,
    pub keyboard: Vec<Vec<Value>>,
    version: String,
    actions: BTreeMap<String, Action>,
}

impl Publication {
    fn button(&mut self, label: &str, action: Action) -> Value {
        let key = format!("a:{}", Uuid::new_v4().simple());
        self.actions.insert(key.clone(), action);
        json!({"text":label, "callback_data":key})
    }
    fn row(&mut self, label: &str, action: Action) {
        let button = self.button(label, action);
        self.keyboard.push(vec![button]);
    }

    fn render(&mut self, card: &Card, w: &Workspace, p: &Approval) {
        let question = p.method == "task_question";
        let total = card.done + card.queue.len();
        let count = if total > 1 {
            format!(" · {} / {total}", card.done + 1)
        } else {
            String::new()
        };
        let name: String = w.members[&self.aid]
            .settings
            .name
            .chars()
            .take(64)
            .collect();
        let kind = if question {
            "任务请示"
        } else {
            "需要你确认"
        };
        self.text = format!("{kind} · {name}{count}");
        let Some(page) = card.page else {
            self.row("查看详情", Action::Show(0));
            return;
        };

        let (mut body, command) = details(p);
        let session = p.method == "confirm" && command.is_some() && has(p, "acceptForSession");
        if let Some(task) = w.tasks.iter().find(|t| t.id == p.task_id) {
            body = format!("任务 · {}\n\n{body}", task.title);
        }
        if question {
            if p.category == "sensitive" {
                body = format!("敏感操作，请核对后作答。\n{body}");
            }
            // Short answers are already legible on their buttons. Include the
            // full text for any option that needs a shortened button label.
            for (i, opt) in p.options.iter().enumerate() {
                if opt.chars().count() > 27 || opt.contains('\n') {
                    body.push_str(&format!("\n{}. {opt}", i + 1));
                }
            }
        } else {
            let prompt = match command {
                _ if !p.allows_once() && !session => "此请求无法批准",
                Some(true) => "允许访问此主机？",
                Some(false) => "允许运行这条命令？",
                None => "",
            };
            if !prompt.is_empty() {
                body = format!("{prompt}\n{body}");
            }
        }
        // Leave space for the title and navigation even with astral characters.
        let mut chunks = vec![0];
        let mut units = 0;
        for (i, ch) in body.char_indices() {
            units += ch.len_utf16();
            if units > 3500 {
                chunks.push(i);
                units = ch.len_utf16();
            }
        }
        const CHOICES: usize = 8;
        let last_body = chunks.len() - 1;
        let last = last_body
            + if question {
                p.options.len().saturating_sub(1) / CHOICES
            } else {
                0
            };
        let page = page.min(last);
        if last > 0 {
            self.text
                .push_str(&format!(" · 第 {} / {} 页", page + 1, last + 1));
        }
        let chunk = page.min(last_body);
        self.text.push_str("\n\n");
        self.text
            .push_str(&body[chunks[chunk]..chunks.get(chunk + 1).copied().unwrap_or(body.len())]);
        if page > 0 {
            self.row(
                if page > last_body {
                    "上一组选项"
                } else {
                    "上一页"
                },
                Action::Show(page - 1),
            );
        }
        if page < last_body {
            self.row("下一页", Action::Show(page + 1));
            return;
        }
        if question {
            self.text.push_str(if p.options.is_empty() {
                "\n\n回复这条消息即可作答。"
            } else {
                "\n\n请选择，或直接回复这条消息。"
            });
            let start = (page - last_body) * CHOICES;
            for (i, opt) in p.options.iter().enumerate().skip(start).take(CHOICES) {
                let snippet: String = opt.lines().next().unwrap_or("").chars().take(27).collect();
                let more = if snippet == *opt { "" } else { "…" };
                self.row(&format!("{}. {snippet}{more}", i + 1), Action::Answer(i));
            }
            if page < last {
                self.row("更多选项", Action::Show(page + 1));
            }
        } else {
            let deny = if cancel_only(p) { "取消" } else { "拒绝" };
            let mut row = vec![self.button(deny, Action::Deny)];
            if p.allows_once() {
                row.push(self.button("允许一次", Action::Once));
            }
            self.keyboard.push(row);
            if session {
                self.row(
                    if command == Some(true) {
                        "本会话允许访问此主机"
                    } else {
                        "本会话允许"
                    },
                    Action::Session,
                );
            }
        }
    }
}

impl Bridge {
    pub(super) fn publication(&self, w: &Workspace) -> Option<Publication> {
        for (key, card) in &self.cards {
            let aid = &card.aid;
            if card.expires != 0 {
                continue;
            }
            let Some(thread) = self
                .topics
                .get(aid)
                .filter(|t| !t.paused)
                .and_then(|t| t.thread)
            else {
                continue;
            };
            let Some(request) = card.queue.first().filter(|r| r.current(w, aid)) else {
                continue;
            };
            let mut view = Publication {
                key: key.clone(),
                aid: aid.clone(),
                thread,
                message: card.message,
                version: card.version.clone(),
                text: String::new(),
                keyboard: vec![],
                actions: BTreeMap::new(),
            };
            view.render(card, w, request.get(w)?);
            return Some(view);
        }
        None
    }

    pub(super) fn published(&mut self, view: Publication, result: &Result<Value, ApiError>) {
        let Some(topic) = self
            .topics
            .get_mut(&view.aid)
            .filter(|t| t.thread == Some(view.thread))
        else {
            return;
        };
        let message = view.message.or_else(|| {
            result.as_ref().ok()?["message_id"]
                .as_i64()
                .filter(|id| *id > 0)
        });
        let Some(card) = self
            .cards
            .get_mut(&view.key)
            .filter(|c| c.version == view.version)
        else {
            // Desktop resolved the request while sendMessage was in flight.
            if view.message.is_none()
                && let Some(message) = message
            {
                self.close_card(
                    &view.aid,
                    message,
                    if view.text.starts_with("任务请示 · ") {
                        "任务请示 · 请以最新进度为准"
                    } else {
                        "请以最新进度为准"
                    },
                );
            }
            return;
        };
        if let (Ok(_), Some(message)) = (result, message) {
            if view.message.is_none() {
                topic.first_message.get_or_insert(message);
            }
            card.message = Some(message);
            card.expires = seconds() + 3600;
            card.actions = view.actions;
        } else if view.message.is_some() && !result.as_ref().is_err_and(|e| e.topic_missing()) {
            // Someone deleted the message. Start with an unexpanded reminder.
            card.message = None;
            card.redraw(None);
        } else {
            topic.paused = true;
            topic.retry = true;
            if view.thread != 0 && result.as_ref().is_err_and(|e| e.topic_missing()) {
                topic.thread = None;
                topic.first_message = None;
                topic.progress = None;
                card.message = None;
                card.redraw(None);
            }
        }
    }
}

// Reserved callbacks and replies to task questions never fall back to prompts,
// even when a stale answer arrives after a desktop decision or a reconnect.
pub(super) struct Input<'a> {
    pub key: Option<&'a str>,
    pub message: &'a Value,
    pub reply: &'a str,
}

impl<'a> Input<'a> {
    pub(super) fn parse(msg: &'a Value, callback: Option<&'a Value>) -> Option<Self> {
        if let Some(cb) = callback {
            let key = cb["data"].as_str().filter(|k| k.starts_with("a:"))?;
            return Some(Self {
                key: Some(key),
                message: msg,
                reply: "",
            });
        }
        if msg["text"]
            .as_str()
            .is_some_and(|s| matches!(s.trim(), "/status" | "/help" | "/start" | "/recent"))
        {
            return None;
        }
        let quoted = msg.get("reply_to_message")?;
        if quoted["from"]["is_bot"] != true || !quoted["text"].as_str()?.starts_with("任务请示 · ")
        {
            return None;
        }
        Some(Self {
            key: None,
            message: quoted,
            reply: msg["text"].as_str().unwrap_or_default().trim(),
        })
    }

    fn resolve(&self, w: &Workspace, aid: &str) -> Option<(String, String, Action)> {
        let b = w.telegram.as_ref()?;
        let (key, card) = b.cards.iter().find(|(_, c)| {
            c.aid == aid && c.message.is_some() && c.message == self.message["message_id"].as_i64()
        })?;
        if card.expires <= seconds()
            || self.message["from"]["id"] != b.bot_id
            || self.message["from"]["is_bot"] != true
            || self.message.get("forward_origin").is_some()
        {
            return None;
        }
        let req = card.queue.first().filter(|r| r.current(w, aid))?;
        let action = if let Some(key) = self.key {
            card.actions.get(key)?.clone()
        } else {
            if card.page.is_none()
                || self.reply.is_empty()
                || req.get(w)?.method != "task_question"
                || (!card
                    .actions
                    .values()
                    .any(|a| matches!(a, Action::Answer(_)))
                    && card
                        .actions
                        .values()
                        .any(|a| matches!(a, Action::Show(n) if Some(*n) > card.page)))
            {
                return None;
            }
            Action::Reply
        };
        Some((key.clone(), req.id.clone(), action))
    }

    pub(super) fn apply(
        &self,
        app: &App,
        aid: &str,
        guard: impl Fn(&mut Workspace) -> Result<(), String>,
    ) -> Result<&'static str, String> {
        let (key, id, action, answer) = {
            let db = app.db.lock().unwrap();
            let w = &db.state;
            let (key, id, action) = self.resolve(w, aid).ok_or("请求已过期")?;
            let answer = match action {
                Action::Reply => self.reply.to_owned(),
                Action::Answer(i) => w.telegram.as_ref().unwrap().cards[&key].queue[0]
                    .get(w)
                    .and_then(|p| p.options.get(i))
                    .ok_or("选项已过期")?
                    .clone(),
                _ => String::new(),
            };
            (key, id, action, answer)
        };
        let validate = |w: &mut Workspace| {
            if !self
                .resolve(w, aid)
                .is_some_and(|(k, current, _)| k == key && current == id)
            {
                return Err("请求已过期".into());
            }
            guard(w)
        };
        let decision = match action {
            Action::Show(page) => {
                app.edit(|w| {
                    validate(w)?;
                    w.telegram
                        .as_mut()
                        .unwrap()
                        .cards
                        .get_mut(&key)
                        .unwrap()
                        .redraw(Some(page));
                    Ok(())
                })?;
                return Ok("正在更新详情");
            }
            Action::Session => "acceptForSession",
            Action::Reply | Action::Answer(_) => {
                // Same path as quoting the question on desktop. This also puts the
                // answer in the owner's chat, rather than just the worker queue.
                app.edit(|w| {
                    validate(w)?;
                    w.chat(
                        aid,
                        super::id(),
                        answer,
                        format!("question:{id}"),
                        String::new(),
                        model::SendMode::Steer,
                    )
                })?;
                app.wake_pending();
                return Ok("已回答");
            }
            Action::Once => "accept",
            Action::Deny => "decline",
        };
        app.decide_approval(aid, &json!({"id":id,"decision":decision}), validate)?;
        Ok("已处理")
    }
}
