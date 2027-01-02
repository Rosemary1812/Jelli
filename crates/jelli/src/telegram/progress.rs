//! One live status message per active topic. Only Telegram's own receipt can
//! supply the edit target. A new run (including a retry) gets a fresh identity.
use super::*;
use inbox::Target;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct View {
    text: String,
    turn: Option<String>,
    stops: Vec<(String, Target)>,
    active: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Panel {
    id: String,
    view: View,
    message: Option<i64>,
    keyboard: Vec<Vec<Value>>,
    pub(super) dirty: bool,
    pub(super) renew: u64,
}

impl Panel {
    pub(super) fn tracks(&self, mid: &str) -> bool {
        self.message.is_some() && self.view.turn.as_deref() == Some(mid)
    }
    pub(super) fn publish(&self, bot: &dyn Bot, user: i64, thread: i64) -> Result<Value, ApiError> {
        let mut args = json!({"chat_id":user,"text":self.view.text,
            "reply_markup":{"inline_keyboard":self.keyboard},"link_preview_options":{"is_disabled":true}});
        if let Some(mid) = self.message {
            args["message_id"] = json!(mid);
            bot.call("editMessageText", args)
        } else {
            if thread != 0 {
                args["message_thread_id"] = json!(thread)
            }
            bot.call("sendMessage", args)
        }
    }
}

fn live(a: &Member) -> Option<&model::Input> {
    a.queue.iter().find(|q| {
        q.status == "sending"
            && q.assignment.is_none()
            && a.engine_for(Some(q)).1 == a.session
            && a.exchange_sender(q).is_none()
    })
}

fn tracked(t: &Task, aid: &str) -> bool {
    t.requester_id == aid && matches!(&*t.status, "running" | "queued" | "waiting")
}

pub(super) fn stopping(w: &Workspace, t: &Task) -> bool {
    w.members.get(w.executor(t)).is_some_and(|a| {
        a.status == "stopping"
            && a.queue.iter().any(|q| {
                q.status == "sending"
                    && q.assignment.as_ref() == Some(&t.id)
                    && q.revision == t.revision
            })
    })
}

impl Bridge {
    fn progress_view(&self, w: &Workspace, aid: &str) -> View {
        let a = &w.members[aid];
        let turn = live(a).map(|q| q.id.clone());
        let mut stops = Vec::new();
        let mut tasks = w.tasks.iter().filter(|t| tracked(t, aid)).peekable();
        let has_tasks = tasks.peek().is_some();
        let active = turn.is_some() || has_tasks;
        let state = if a.status == "stopping" && turn.is_some() {
            "正在停止"
        } else if self.waiting(w, aid) {
            "等待你确认"
        } else if turn.is_some() || has_tasks {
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
        if let Some(mid) = &turn
            && a.status != "stopping"
        {
            stops.push(("停止本轮".into(), Target::Turn(mid.clone())));
        }
        let mut lines = vec![format!("{} · {} · {state}", device(), a.settings.name)];
        for (i, t) in tasks.take(20).enumerate() {
            let ending = stopping(w, t);
            let state = if ending {
                "正在停止"
            } else {
                match &*t.status {
                    "waiting" => "等待中",
                    "queued" => "排队中",
                    _ => "运行中",
                }
            };
            lines.push(format!(
                "{}. {} · {state}",
                i + 1,
                outbox::visible(&t.title)
                    .chars()
                    .take(100)
                    .collect::<String>()
            ));
            if !ending {
                stops.push((
                    format!("停止任务 {}", i + 1),
                    Target::Task {
                        id: t.id.clone(),
                        revision: t.revision,
                        turn: t.turn.clone(),
                        status: t.status.clone(),
                    },
                ));
            }
        }
        View {
            text: lines.join("\n"),
            turn,
            stops,
            active,
        }
    }

    pub(super) fn sync_progress(&mut self, w: &Workspace) {
        for (aid, a) in &w.members {
            if let Some(t) = self.topics.get(aid)
                && !t.paused
                && t.session == a.session
                && (t.progress.is_some()
                    || live(a).is_some()
                    || w.tasks.iter().any(|t| tracked(t, aid)))
            {
                self.progress(w, aid);
            }
        }
    }

    pub(super) fn progress(&mut self, w: &Workspace, aid: &str) -> bool {
        let view = self.progress_view(w, aid);
        let slot = &mut self.topics.get_mut(aid).unwrap().progress;
        if let Some(old) = slot {
            if old.view == view && old.renew > seconds() {
                return false;
            }
            if old.view.active && !view.active {
                let previous = slot.take().unwrap();
                if let Some(mid) = previous.message {
                    let a = &w.members[aid];
                    let ended = previous
                        .view
                        .turn
                        .and_then(|tid| a.messages.iter().rev().find(|m| m.id == tid));
                    let label = match ended.map(|m| m.status.as_str()) {
                        Some("cancelled") => "本轮已停止",
                        Some("sent") => "本轮已完成",
                        Some("failed" | "interrupted" | "not_sent") => "本轮未完成，请在电脑上查看",
                        _ => "本轮已结束",
                    };
                    self.close_card(
                        aid,
                        mid,
                        &format!("{} · {} · {label}", device(), a.settings.name),
                    );
                }
                return true;
            }
        }
        let (key, message) = slot
            .take()
            .map(|p| (p.id, p.message))
            .unwrap_or_else(|| (id(), None));
        let mut keyboard = vec![vec![
            self.button(aid, "刷新进度", Target::Status),
            self.button(aid, "最近对话", Target::Recent),
        ]];
        for (label, target) in &view.stops {
            keyboard.push(vec![self.button(aid, label, target.clone())]);
        }
        self.topics.get_mut(aid).unwrap().progress = Some(Panel {
            id: key,
            message,
            keyboard,
            view,
            dirty: true,
            renew: seconds() + 3500,
        });
        true
    }

    pub(super) fn progress_sent(
        &mut self,
        aid: &str,
        session: &str,
        thread: i64,
        sent: Panel,
        result: &Result<Value, ApiError>,
    ) {
        let Some(topic) = self
            .topics
            .get_mut(aid)
            .filter(|t| !t.paused && t.session == session && t.thread == Some(thread))
        else {
            return;
        };
        let mid = sent.message.or_else(|| {
            result.as_ref().ok()?["message_id"]
                .as_i64()
                .filter(|i| *i > 0)
        });
        let Some(panel) = topic.progress.as_mut().filter(|p| p.id == sent.id) else {
            // The run finished during sendMessage. Never bind its receipt to
            // the next run. Edits already have a terminal receipt in the queue.
            if sent.message.is_none()
                && let Some(mid) = mid
            {
                self.close_card(aid, mid, "本轮已结束");
            }
            return;
        };
        match result {
            Ok(_) if mid.is_some() => {
                if sent.message.is_none() && topic.first_message.is_none() {
                    topic.first_message = mid;
                }
                panel.message = mid;
                panel.dirty = panel.keyboard != sent.keyboard;
            }
            Err(e) if e.topic_missing() => {
                topic.paused = true;
                topic.retry = true;
                if thread != 0 {
                    topic.thread = None;
                    topic.first_message = None;
                }
                topic.progress = None;
            }
            Err(e) if sent.message.is_some() && e.message_missing() => {
                panel.message = None;
                panel.dirty = true;
            }
            // A malformed status message should never block delivery of replies.
            _ => {
                panel.dirty = panel.keyboard != sent.keyboard;
            }
        }
    }
}
