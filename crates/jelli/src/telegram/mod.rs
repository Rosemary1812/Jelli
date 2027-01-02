//! One private Telegram chat per workspace. The local session and its owner stay
//! authoritative. A topic is never resolved via the desktop's current selection.
use super::*;
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::thread;

mod approvals;
mod inbox;
mod media;
mod outbox;
mod progress;
mod secret;
#[cfg(test)]
mod tests;
mod transport;

pub(super) use outbox::record;

#[derive(Clone, Debug)]
pub(super) struct ApiError {
    pub code: u16,
    pub retry_after: u64,
    pub message: String,
}

pub(super) trait Bot: Send + Sync {
    fn call(&self, method: &str, data: Value) -> Result<Value, ApiError>;
    fn download(&self, path: &str) -> Result<Vec<u8>, ApiError>;
    fn upload(
        &self,
        method: &str,
        data: Value,
        field: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> Result<Value, ApiError>;
}

fn seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn device() -> &'static str {
    if cfg!(windows) {
        "Windows"
    } else if cfg!(target_os = "macos") {
        "Mac"
    } else {
        "Jelli"
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Bridge {
    // A fresh generation fences long polls and uploads left over from disconnect.
    generation: String,
    bot_id: i64,
    username: String,
    owner: Option<i64>,
    // An older pairing only authorized Ask-capped chat, never approvals.
    #[serde(default)]
    desktop_permissions: bool,
    offset: i64,
    last_update: u64,
    topics: BTreeMap<String, Topic>,
    controls: VecDeque<inbox::Button>,
    #[serde(default)]
    cards: BTreeMap<String, approvals::Card>,
    pending: VecDeque<outbox::Delivery>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Topic {
    name: String,
    session: String,
    // None = creation pending, zero = General. Positive values come from Telegram.
    thread: Option<i64>,
    since: u64,
    paused: bool,
    // A failed delivery can be retried for this session. A changed identity
    // must instead discard old deliveries and wait for desktop confirmation.
    #[serde(default)]
    retry: bool,
    // Telegram dates have second precision. This id disambiguates replies
    // to the welcome message sent immediately after re-confirmation.
    #[serde(default)]
    first_message: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    progress: Option<progress::Panel>,
}

fn accessible(member: &Member) -> bool {
    member.owner_id.is_empty() && member.id != channel::COORDINATOR && member.setup() == "ready"
}

// Revoke unsent mobile inputs only. A running turn remains under desktop control.
fn revoke_inputs(a: &mut Member, prefix: &str) -> bool {
    let revoked: HashSet<_> = a
        .queue
        .iter()
        .filter(|q| {
            q.id.starts_with(prefix)
                && matches!(
                    q.status.as_str(),
                    "queued"
                        | "guiding"
                        | "dispatching"
                        | "accepted"
                        | "deferred"
                        | "paused"
                        | "not_sent"
                )
        })
        .flat_map(|q| std::iter::once(&q.id).chain(&q.joined))
        .cloned()
        .collect();
    if revoked.is_empty() {
        return false;
    }
    a.queue.retain(|q| !revoked.contains(&q.id));
    for m in a.messages.matching_mut(|m| revoked.contains(&m.id)) {
        m.status = if matches!(m.status.as_str(), "dispatching" | "accepted") {
            "unconfirmed"
        } else {
            "cancelled"
        }
        .into();
    }

    // A desktop steer cannot run without its parent until the user confirms.
    // A private agent message can still run as its own exchange with the sender.
    let mut wake = false;
    for i in 0..a.queue.len() {
        let q = &mut a.queue[i];
        if q.status != "guiding" || !revoked.contains(&q.parent) {
            continue;
        }
        q.parent.clear();
        let mid = q.id.clone();
        let private = a.exchange_sender(&a.queue[i]).is_some();
        a.delivery(&mid, if private { "queued" } else { "paused" });
        wake |= private;
    }
    wake
}

// Upgrade in the workspace transaction, before any poller or delivery starts.
// Keep the bot credential and consumed offset, not the previous owner's grant.
pub(crate) fn recover(w: &mut Workspace) {
    let Some(mut b) = w.telegram.take() else {
        return;
    };
    if b.owner.is_some() && !b.desktop_permissions {
        let prefix = format!("tg:{}:", b.generation);
        for member in w.members.values_mut() {
            revoke_inputs(member, &prefix);
        }
        b.owner = None;
        b.generation = id();
        b.topics.clear();
        b.controls.clear();
        b.cards.clear();
        b.pending.clear();
    }
    if !w.telegram_enabled {
        b.suspend(w);
        w.telegram = Some(b);
        return;
    }
    b.after_restart();
    if b.owner.is_some() {
        b.sync_progress(w);
        b.sync_cards(w);
    }
    w.telegram = Some(b);
}

impl Workspace {
    fn active_telegram(&self) -> Option<&Bridge> {
        self.telegram.as_ref().filter(|_| self.telegram_enabled)
    }
}

impl Bridge {
    // Keep the pairing and topic mapping. Fence old workers and invalidate
    // queued messages and buttons before allowing a later restart.
    fn suspend(&mut self, w: &mut Workspace) -> bool {
        let prefix = format!("tg:{}:", self.generation);
        let mut wake = false;
        for member in w.members.values_mut() {
            wake |= revoke_inputs(member, &prefix);
        }
        self.generation = id();
        self.controls.clear();
        self.cards.clear();
        self.pending.clear();
        for topic in self.topics.values_mut() {
            topic.progress = None;
            topic.first_message = None;
        }
        wake
    }

    fn topic(&self, thread: i64) -> Option<(&str, &Topic)> {
        self.topics
            .iter()
            .find(|(_, t)| t.thread == Some(thread) && !t.paused)
            .map(|(a, t)| (a.as_str(), t))
    }
    fn invalidate(&mut self, aid: &str) {
        if let Some(topic) = self.topics.get_mut(aid) {
            topic.progress = None;
        }
        self.cards.retain(|_, card| card.aid != aid);
        self.pending.retain(|p| p.aid != aid);
        self.controls.retain(|b| b.aid != aid);
    }
}

// Never serialize pairing codes, tokens or HTTP errors as workspace state.
#[derive(Default)]
struct Live {
    generation: String,
    code: String,
    expires: u64,
    inbound_error: String,
    outbound_error: String,
    stopped: bool,
}
impl Live {
    fn issue(&mut self) {
        self.code = Uuid::new_v4().simple().to_string();
        self.expires = seconds() + 300;
    }
}

#[derive(Default)]
pub(super) struct Service {
    setup: Mutex<()>,
    delivery: Mutex<()>,
    incoming: Mutex<()>,
    live: Mutex<Live>,
}

impl App {
    fn telegram_status(&self) -> Value {
        let db = self.db.lock().unwrap();
        let live = self.telegram.live.lock().unwrap();
        let mut status = json!({
            "state":"off", "device":device(), "error":"", "bot":"", "link":"",
            "code":"", "expires":0, "topics":[]
        });
        let Some(b) = db.state.active_telegram() else {
            return status;
        };
        status["bot"] = json!(b.username);
        status["state"] = json!(if b.owner.is_some() {
            "paired"
        } else {
            "pairing"
        });
        if b.generation == live.generation {
            if live.stopped {
                status["state"] = json!("error");
            }
            status["error"] = json!(if !live.inbound_error.is_empty() {
                &live.inbound_error
            } else {
                &live.outbound_error
            });
            if !live.stopped && b.owner.is_none() && live.expires > seconds() {
                status["expires"] = json!(live.expires);
                status["code"] = json!(live.code);
                status["link"] = json!(format!("https://t.me/{}?start={}", b.username, live.code));
            }
        }
        if status["error"] == "" && b.topics.values().any(|t| t.retry) {
            status["error"] = json!("Telegram 话题已关闭或不存在");
        }
        let mut topics: Vec<_> = b
            .topics
            .iter()
            .filter_map(|(aid, t)| {
                let a = db.state.members.get(aid)?;
                Some(json!({
                    "agentId":aid,"name":a.settings.name,"sessionId":a.session,
                    "main":aid==&db.state.main,"paused":t.paused
                }))
            })
            .collect();
        topics.sort_by_key(|t| t["main"] != true);
        status["topics"] = json!(topics);
        status
    }

    pub(super) fn telegram_api(&self, method: &str, args: &Value) -> Result<Value, String> {
        if method == "telegram_status" {
            return Ok(self.telegram_status());
        }
        // Serialize desktop configuration only. Never hold a workspace lock over HTTPS.
        let _guard = self.telegram.setup.lock().unwrap();
        if method == "telegram_set_enabled" {
            let enabled = args["enabled"].as_bool().ok_or("enabled 必须为布尔值")?;
            if self.db.lock().unwrap().state.telegram_enabled == enabled {
                return Ok(json!(enabled));
            }
            // Drain in-flight inputs and uploads without holding the database.
            // Long polls can finish later, but their generation is revoked.
            let _incoming = self.telegram.incoming.lock().unwrap();
            let _transfer = self.telegram.delivery.lock().unwrap();
            let wake = self.edit(|w| {
                w.telegram_enabled = enabled;
                let Some(mut bridge) = w.telegram.take() else {
                    return Ok(false);
                };
                let wake = if enabled {
                    // Skip updates sent while disabled, including the boundary second.
                    for topic in bridge.topics.values_mut() {
                        topic.since = seconds() + 1;
                    }
                    false
                } else {
                    bridge.suspend(w)
                };
                w.telegram = Some(bridge);
                Ok(wake)
            })?;
            if enabled {
                restore(self);
            } else {
                *self.telegram.live.lock().unwrap() = Live::default();
            }
            if wake {
                self.wake_pending();
            }
            return Ok(json!(enabled));
        }
        if !self.db.lock().unwrap().state.telegram_enabled {
            return Err("请先在实验性功能中开启 Telegram".into());
        }
        match method {
            "telegram_connect" => {
                if self.db.lock().unwrap().state.telegram.is_some() {
                    return Err("请先断开已有的 Telegram 连接".into());
                }
                let token = required(args, "token")?;
                let client = transport::Client::new(&token).map_err(|e| e.message)?;
                let (bot_id, username) = configure(&client)?;
                let b = Bridge {
                    generation: id(),
                    bot_id,
                    username,
                    ..Default::default()
                };
                secret::save(&self.root, &token)?;
                if let Err(e) = self.edit(|w| {
                    w.telegram = Some(b.clone());
                    Ok(())
                }) {
                    let _ = secret::remove(&self.root);
                    return Err(e);
                }
                if let Err(e) = launch(self, b.generation, true, Arc::new(client)) {
                    self.edit(|w| {
                        w.telegram = None;
                        Ok(())
                    })?;
                    *self.telegram.live.lock().unwrap() = Live::default();
                    secret::remove(&self.root)?;
                    return Err(e);
                }
            }
            "telegram_pair" => {
                let db = self.db.lock().unwrap();
                let b = db.state.active_telegram().ok_or("请先连接 Telegram")?;
                if b.owner.is_some() {
                    return Err("已配对，请先解绑".into());
                }
                self.telegram.live.lock().unwrap().issue();
            }
            "telegram_resume" => {
                let aid = required(args, "agentId")?;
                let sid = required(args, "sessionId")?;
                self.edit(|w| {
                    let a = w.member(&aid)?;
                    if a.session != sid || !accessible(a) {
                        return Err("会话已更换，请刷新后确认".into());
                    }
                    let main = w.main == aid;
                    let b = w.telegram.as_mut().ok_or("连接已断开")?;
                    let topic = b.topics.get_mut(&aid).ok_or("话题已移除")?;
                    if !topic.paused {
                        return Err("话题未暂停".into());
                    }
                    let retry = topic.retry && topic.session == sid;
                    topic.paused = false;
                    topic.retry = false;
                    topic.session = sid;
                    if !retry {
                        topic.since = seconds() + 1;
                        topic.first_message = None;
                    }
                    if main {
                        topic.thread = Some(0)
                    }
                    if !retry {
                        b.invalidate(&aid);
                    } else {
                        b.remind(&aid);
                    }
                    b.welcome(&aid);
                    Ok(())
                })?;
            }
            "telegram_disconnect" => {
                // Wait for any already-started transfer. After revocation
                // returns no outstanding worker can start another upload.
                let _transfer = self.telegram.delivery.lock().unwrap();
                let wake = self.edit(|w| {
                    let mut wake = false;
                    if let Some(b) = w.telegram.take() {
                        let prefix = format!("tg:{}:", b.generation);
                        for a in w.members.values_mut() {
                            wake |= revoke_inputs(a, &prefix);
                        }
                    }
                    Ok(wake)
                })?;
                if wake {
                    self.wake_pending();
                }
                *self.telegram.live.lock().unwrap() = Live::default();
                secret::remove(&self.root)?;
            }
            _ => return Err("未知的 Telegram 操作".into()),
        }
        Ok(self.telegram_status())
    }

    fn active_bridge(&self, generation: &str) -> bool {
        self.db
            .lock()
            .unwrap()
            .state
            .active_telegram()
            .is_some_and(|b| b.generation == generation)
    }
    fn report(&self, generation: &str, outgoing: bool, error: &str) {
        let mut live = self.telegram.live.lock().unwrap();
        if live.generation == generation {
            let field = if outgoing {
                &mut live.outbound_error
            } else {
                &mut live.inbound_error
            };
            error.clone_into(field);
        }
    }
    fn stop_bridge(&self, generation: &str, error: &str) {
        let mut live = self.telegram.live.lock().unwrap();
        if live.generation == generation {
            live.stopped = true;
            error.clone_into(&mut live.inbound_error);
        }
    }
}

fn configure(bot: &dyn Bot) -> Result<(i64, String), String> {
    let me = bot.call("getMe", json!({})).map_err(|e| e.message)?;
    let id = me["id"]
        .as_i64()
        .filter(|i| *i > 0)
        .ok_or("机器人编号无效")?;
    let name = required(&me, "username")?;
    if !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
        return Err("机器人名称无效".into());
    }
    let info = bot
        .call("getWebhookInfo", json!({}))
        .map_err(|e| e.message)?;
    if info["url"] != "" {
        return Err("此机器人已配置 Webhook，请使用独立的机器人".into());
    }
    // getMe omits callback_query_mode. Request "default" even for a bot with
    // topics enabled: callbacks must carry their original message and chat.
    let updated = bot
        .call(
            "setMySettings",
            json!({
                "has_topics_enabled": true,
                "allows_users_to_create_topics": false,
                "has_topic_sidebar": true,
                "callback_query_mode": "default"
            }),
        )
        .map_err(|e| e.message)?;
    if updated != true {
        return Err("Telegram 未确认机器人设置，请稍后重试".into());
    }
    let confirmed = bot.call("getMe", json!({})).map_err(|e| e.message)?;
    if confirmed["id"] != id
        || confirmed["username"] != name
        || confirmed["has_topics_enabled"] != true
        || confirmed["allows_users_to_create_topics"] != false
        || confirmed["has_topic_sidebar"] != true
        || confirmed
            .get("callback_query_mode")
            .is_some_and(|mode| mode != "default")
    {
        return Err("Telegram 话题或按钮设置未生效，请检查机器人设置后重试".into());
    }
    Ok((id, name))
}

fn launch(app: &App, generation: String, unpaired: bool, bot: Arc<dyn Bot>) -> Result<(), String> {
    let mut live = Live {
        generation: generation.clone(),
        ..Default::default()
    };
    if unpaired {
        live.issue();
    }
    *app.telegram.live.lock().unwrap() = live;
    for (name, worker) in [
        ("telegram-in", inbox::poll as fn(App, String, Arc<dyn Bot>)),
        ("telegram-out", outbox::send),
    ] {
        let (app, generation, bot) = (app.clone(), generation.clone(), bot.clone());
        thread::Builder::new()
            .name(name.into())
            .spawn(move || worker(app, generation, bot))
            .map_err(|_| "无法启动 Telegram，请断开后重新连接")?;
    }
    Ok(())
}

pub(super) fn restore(app: &App) {
    let Some((generation, bot_id, unpaired)) = app
        .db
        .lock()
        .unwrap()
        .state
        .active_telegram()
        .map(|b| (b.generation.clone(), b.bot_id, b.owner.is_none()))
    else {
        return;
    };
    let app = app.clone();
    thread::spawn(move || {
        let _guard = app.telegram.setup.lock().unwrap();
        if !app.active_bridge(&generation) {
            return;
        }
        let result = (|| -> Result<(), String> {
            let token = secret::load(&app.root)?.ok_or("未找到 Telegram 凭据，请断开后重新连接")?;
            if token
                .split(':')
                .next()
                .and_then(|id| id.parse::<i64>().ok())
                != Some(bot_id)
            {
                return Err("Telegram 凭据已更换，请重新配对".into());
            }
            let client = transport::Client::new(&token).map_err(|e| e.message)?;
            launch(&app, generation.clone(), unpaired, Arc::new(client))
        })();
        if let Err(error) = result {
            *app.telegram.live.lock().unwrap() = Live {
                generation,
                inbound_error: error,
                stopped: true,
                ..Default::default()
            };
        }
    });
}
