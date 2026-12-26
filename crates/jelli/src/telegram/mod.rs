//! One private Telegram chat per workspace. The local session and its owner stay
//! authoritative. A topic is never resolved via the desktop's current selection.
use super::*;
use std::collections::{BTreeMap, VecDeque};
use std::thread;

mod inbox;
mod media;
mod outbox;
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
    offset: i64,
    last_update: u64,
    topics: BTreeMap<String, Topic>,
    controls: VecDeque<inbox::Button>,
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
}

fn accessible(member: &Member) -> bool {
    member.owner_id.is_empty() && member.id != channel::COORDINATOR && member.setup() == "ready"
}

impl Bridge {
    fn topic(&self, thread: i64) -> Option<(&str, &Topic)> {
        self.topics
            .iter()
            .find(|(_, t)| t.thread == Some(thread) && !t.paused)
            .map(|(a, t)| (a.as_str(), t))
    }
    fn invalidate(&mut self, aid: &str) {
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
    live: Mutex<Live>,
}

impl App {
    fn telegram_status(&self) -> Value {
        let db = self.db.lock().unwrap();
        let live = self.telegram.live.lock().unwrap();
        let mut status = json!({"state":"off","device":device(),"error":"","bot":"","link":"","code":"","expires":0,"topics":[]});
        let Some(b) = db.state.telegram.as_ref() else {
            return status;
        };
        status["bot"] = json!(b.username);
        status["state"] = json!(if b.owner.is_some() {
            "paired"
        } else {
            "pairing"
        });
        if b.generation == live.generation {
            status["error"] = json!(if !live.inbound_error.is_empty() {
                &live.inbound_error
            } else {
                &live.outbound_error
            });
            if b.owner.is_none() && live.expires > seconds() {
                status["expires"] = json!(live.expires);
                status["code"] = json!(live.code);
                status["link"] = json!(format!("https://t.me/{}?start={}", b.username, live.code));
            }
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
                launch(self, b.generation, true, Arc::new(client))?;
            }
            "telegram_pair" => {
                let db = self.db.lock().unwrap();
                let b = db.state.telegram.as_ref().ok_or("请先连接 Telegram")?;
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
                    topic.paused = false;
                    topic.session = sid;
                    topic.since = seconds() + 1;
                    if main {
                        topic.thread = Some(0)
                    }
                    b.invalidate(&aid);
                    b.welcome(&aid);
                    Ok(())
                })?;
            }
            "telegram_disconnect" => {
                self.edit(|w| {
                    if let Some(b) = w.telegram.take() {
                        let prefix = format!("tg:{}:", b.generation);
                        // Unsent inputs are revoked. A turn already running on the computer
                        // remains under desktop control, as do unrelated local requests.
                        for a in w.members.values_mut() {
                            let ids: Vec<_> = a
                                .queue
                                .iter()
                                .filter(|q| {
                                    q.id.starts_with(&prefix)
                                        && matches!(
                                            &*q.status,
                                            "queued"
                                                | "guiding"
                                                | "deferred"
                                                | "paused"
                                                | "not_sent"
                                        )
                                })
                                .map(|q| q.id.clone())
                                .collect();
                            for mid in ids {
                                a.queue.retain(|q| q.id != mid);
                                if let Some(m) = a.messages.by_id_mut(&mid) {
                                    m.status = "cancelled".into()
                                }
                            }
                        }
                    }
                    Ok(())
                })?;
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
            .telegram
            .as_ref()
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
    if me["has_topics_enabled"] != true
        || me["allows_users_to_create_topics"] == true
        || me["has_topic_sidebar"] != true
    {
        let enabled=bot.call("setMySettings",json!({"has_topics_enabled":true,"allows_users_to_create_topics":false,"has_topic_sidebar":true}));
        if !matches!(enabled, Ok(Value::Bool(true))) && me["has_topics_enabled"] != true {
            return Err("请在 BotFather 开启私聊话题（Topics）后重新连接".into());
        }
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
        .telegram
        .as_ref()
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
                ..Default::default()
            };
        }
    });
}
