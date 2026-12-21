// The channel owns a timeline, not a second copy of pending approvals.
// All model-selected actions in a turn are validated and committed by App::edit.
use super::*;
use std::collections::BTreeMap;
use std::path::Path;

pub const COORDINATOR: &str = "channel:coordinator";

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Channel {
    entries: Vec<Entry>,
    turns: BTreeMap<String, Turn>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Turn {
    source: String,
    visible: u32,
    tasks: BTreeMap<String, u32>,
    sessions: BTreeMap<String, String>,
    depth: u8,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Entry {
    id: String,
    agent_id: String,
    text: String,
    created_at: String,
    question_id: String,
    reply_to: String,
    sequence: u32,
    deliveries: Vec<Delivery>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Delivery {
    agent_id: String,
    task_id: String,
    message_id: String,
    kind: String,
    text: String,
    status: String,
    result: String,
}
impl Entry {
    fn new(agent: &str, body: &str, sequence: u32) -> Self {
        Self {
            id: id(),
            agent_id: agent.into(),
            text: body.into(),
            created_at: now(),
            sequence,
            ..Default::default()
        }
    }
}
impl Workspace {
    pub fn publish_question(&mut self, agent: &str, question: &str, qid: &str) {
        let mut e = Entry::new(agent, question, self.sequence.wrapping_add(1));
        e.id = format!("question:{qid}");
        e.question_id = qid.into();
        self.channel.entries.push(e);
    }
    fn channel_question(&self, qid: &str) -> Option<(&Member, &Approval)> {
        if qid.is_empty() {
            return None;
        }
        self.members.values().find_map(|m| {
            m.approvals
                .iter()
                .find(|a| a.id == qid && a.method == "task_question" && a.category == "question")
                .map(|a| (m, a))
        })
    }
    pub fn channel_pending(&self) -> u32 {
        if !self.channel_enabled {
            return 0;
        }
        let pending: std::collections::HashSet<_> = self
            .members
            .values()
            .flat_map(|m| m.approvals.iter())
            .filter(|a| a.method == "task_question" && a.status == "pending")
            .map(|a| &a.id)
            .collect();
        self.channel
            .entries
            .iter()
            .filter(|e| pending.contains(&e.question_id))
            .count() as u32
    }
    fn channel_row(&self, e: &Entry) -> Value {
        let question = self.channel_question(&e.question_id).map(|(_, a)| a);
        let role = if e.agent_id.is_empty() {
            "user"
        } else {
            "assistant"
        };
        let deliveries = e
            .deliveries
            .iter()
            .map(|d| {
                let task = self.tasks.iter().find(|t| t.id == d.task_id);
                let status = if d.kind == "stop" {
                    task.map(|t| t.status.as_str()).unwrap_or(&d.status)
                } else if matches!(d.status.as_str(), "queued" | "guiding") {
                    // A steering message may be consumed by an existing turn, without
                    // a separate finish callback. Read the recipient's actual receipt.
                    let executor = task.map_or(d.agent_id.as_str(), |t| self.executor(t));
                    self.members
                        .get(executor)
                        .and_then(|m| m.messages.iter().rev().find(|m| m.id == d.message_id))
                        .map_or(d.status.as_str(), |m| m.status.as_str())
                } else {
                    &d.status
                };
                json!({
                    "agent_id":d.agent_id, "task_id":d.task_id, "text":d.text,
                    "status":status, "kind":d.kind
                })
            })
            .collect::<Vec<_>>();
        json!({
            "id":e.id, "agent_id":e.agent_id, "text":e.text, "role":role,
            "created_at":e.created_at, "question_id":e.question_id,
            "reply_to":e.reply_to, "deliveries":deliveries,
            "task_id":question.map_or("",|a|a.task_id.as_str()),
            "options":question.map(|a|a.options.as_slice()).unwrap_or_default(),
            "status":question.map_or("sent",|a|a.status.as_str()),
            "answer":question.map_or("",|a|a.answer.as_str())
        })
    }

    pub fn channel_inquiry(&self, mid: &str) -> bool {
        self.channel.entries.iter().rev().any(|entry| {
            entry
                .deliveries
                .iter()
                .any(|d| d.message_id == mid && matches!(d.kind.as_str(), "ask" | "consult"))
        })
    }
    fn channel_busy(&self) -> bool {
        self.channel.turns.keys().any(|k| k.starts_with("wait:"))
            || self.members.get(COORDINATOR).is_some_and(|a| {
                a.queue
                    .iter()
                    .any(|q| matches!(q.status.as_str(), "sending" | "queued"))
            })
    }

    pub fn reset_channel_coordinator(&mut self) -> Result<(), String> {
        if self.channel_busy() {
            return Err("请示频道正在协调，请等本轮结束后再更换主 Agent".into());
        }
        // The next channel turn starts with the new owner's settings and a fresh session.
        self.members.remove(COORDINATOR);
        self.channel.turns.clear();
        Ok(())
    }

    pub fn set_channel_enabled(&mut self, enabled: bool) -> Result<bool, String> {
        if self.channel_enabled && !enabled && self.channel_busy() {
            return Err("请示频道正在协调，请等本轮结束后再关闭".into());
        }
        self.channel_enabled = enabled;
        Ok(enabled)
    }

    fn require_channel(&self) -> Result<(), String> {
        if !self.channel_enabled {
            return Err("请示频道未开启".into());
        }
        Ok(())
    }

    pub fn channel_read(&self) -> Result<Value, String> {
        self.require_channel()?;
        let m = self.members.get(COORDINATOR);
        let approvals = m
            .into_iter()
            .flat_map(|a| &a.approvals)
            .filter(|p| p.status == "pending" && p.method == "workspace/channel_commit")
            .map(|p| json!({"id":p.id,"detail":p.detail,"owner":self.main}))
            .collect::<Vec<_>>();
        Ok(json!({
            "sequence":self.sequence,"busy":self.channel_busy(),"error":m.map_or("",|a|a.error.as_str()),
            "approvals":approvals,
            "messages":self.channel.entries.iter().map(|e|self.channel_row(e)).collect::<Vec<_>>()
        }))
    }

    pub fn channel_approval_summary(&self, args: &Value) -> Result<String, String> {
        let (_, _, source) = self.channel_turn()?;
        let actions: Vec<Action> =
            serde_json::from_value(args["actions"].clone()).map_err(|e| e.to_string())?;
        let mut lines = vec![format!(
            "请示频道 · 仅批准本次安排（4 分钟后过期）\n你的原话：{}",
            source.text
        )];
        for a in actions {
            let label = match a.kind.as_str() {
                "stop" => "停止任务",
                "start" => "新建任务",
                "ask" => "追问",
                "consult" => "私下咨询",
                "answer" => "答复",
                "message" => "指导",
                "say" => "频道发言",
                _ => return Err("未知频道操作".into()),
            };
            let question = self.channel_question(&a.question_id);
            let task = self.tasks.iter().find(|t| t.id == a.task_id);
            let recipient = question
                .map(|(m, _)| m.identity())
                .or_else(|| task.map(|t| t.assignee_id.as_str()))
                .unwrap_or(&a.target_id);
            let name = self
                .members
                .get(recipient)
                .map_or("", |m| m.settings.name.as_str());
            let subject = question
                .map(|(_, q)| q.detail.as_str())
                .or_else(|| task.map(|t| t.title.as_str()))
                .unwrap_or(&a.title);
            lines.push(format!("{label} · {name} {subject}\n{}", a.text));
        }
        Ok(lines.join("\n\n"))
    }
    pub fn channel_send(&mut self, root: &Path, args: &Value) -> Result<String, String> {
        self.require_channel()?;
        let body = required(args, "text")?;
        let reply = text(args, "reply_to");
        let visible = args["visible_seq"]
            .as_u64()
            .unwrap_or(self.sequence as u64)
            .min(self.sequence as u64) as u32;
        if !reply.is_empty()
            && !self
                .channel
                .entries
                .iter()
                .any(|m| m.id == reply && m.sequence <= visible)
        {
            return Err("引用的频道消息不存在".into());
        }
        let main = self.member(&self.main)?;
        main.require_connection()?;
        let mut settings = main.settings.clone();
        let folder = root.join("channel-workspace");
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        settings.workspace = folder.to_string_lossy().into_owned();
        let coordinator = self.members.entry(COORDINATOR.into()).or_insert_with(|| {
            let mut m = Member::new(settings.clone());
            m.id = COORDINATOR.into();
            m.owner_id = self.main.clone();
            m
        });
        if coordinator.settings != settings {
            if coordinator.sending() || !coordinator.queue.is_empty() {
                return Err("频道仍在处理上一条发言，稍后再试".into());
            }
            coordinator.settings = settings;
            coordinator.session = id();
        }
        let mut entry = Entry::new("", &body, self.sequence.wrapping_add(1));
        entry.reply_to = reply;
        let mid = entry.id.clone();
        coordinator.error.clear();
        coordinator.enqueue(
            mid.clone(),
            body,
            String::new(),
            "user",
            entry.reply_to.clone(),
            None,
        );
        let tasks = self
            .tasks
            .iter()
            .filter(|t| {
                !matches!(
                    t.status.as_str(),
                    "completed" | "cancelled" | "failed" | "unknown"
                )
            })
            .map(|t| (t.id.clone(), t.revision))
            .collect();
        let sessions = self
            .members
            .values()
            .filter(|m| m.owner_id.is_empty())
            .map(|m| (m.id.clone(), m.session.clone()))
            .collect();
        self.channel.turns.insert(
            mid.clone(),
            Turn {
                source: mid.clone(),
                visible,
                tasks,
                sessions,
                depth: 0,
            },
        );
        self.channel.entries.push(entry);
        Ok(mid)
    }
    fn channel_turn(&self) -> Result<(&str, &Turn, &Entry), String> {
        self.require_channel()?;
        let q = self
            .member(COORDINATOR)?
            .queue
            .iter()
            .find(|q| q.status == "sending")
            .ok_or("频道回合已结束")?;
        let turn = self
            .channel
            .turns
            .get(&q.id)
            .ok_or("该回合已提交，不能再次派发")?;
        let entry = self
            .channel
            .entries
            .iter()
            .find(|e| e.id == turn.source)
            .ok_or("找不到原始发言")?;
        Ok((&q.id, turn, entry))
    }
    fn available_task(&self, t: &Task, turn: &Turn) -> bool {
        turn.tasks.get(&t.id) == Some(&t.revision)
            && !matches!(
                t.status.as_str(),
                "completed" | "cancelled" | "failed" | "unknown"
            )
    }
    pub fn channel_context(&self, root: &Path) -> Result<Value, String> {
        let (_, turn, source) = self.channel_turn()?;
        let agents = self.members.values().filter(|m| turn.sessions.contains_key(&m.id)).map(|m| {
            let duty = if m.settings.duty.is_empty() { documents::profile_summary(root, m).0 } else { m.settings.duty.clone() };
            json!({"id":m.id,"name":m.settings.name,"duty":duty,"status":awareness::member_status(m)})
        }).collect::<Vec<_>>();
        let tasks = self
            .tasks
            .iter()
            .filter(|t| self.available_task(t, turn))
            .map(|t| {
                json!({
                    "id":t.id,"agent_id":t.assignee_id,"title":t.title,
                    "status":t.status,"revision":t.revision
                })
            })
            .collect::<Vec<_>>();
        let visible = || {
            self.channel
                .entries
                .iter()
                .filter(|m| m.sequence <= turn.visible)
        };
        let pending = visible()
            .filter(|m| {
                self.channel_question(&m.question_id)
                    .is_some_and(|(_, a)| a.status == "pending")
            })
            .map(|m| self.channel_row(m))
            .collect::<Vec<_>>();
        let mut recent = visible()
            .rev()
            .take(32)
            .map(|m| self.channel_row(m))
            .collect::<Vec<_>>();
        recent.reverse();
        let quoted = visible()
            .find(|e| e.id == source.reply_to)
            .map(|e| self.channel_row(e));
        let consultations = source
            .deliveries
            .iter()
            .filter(|d| d.kind == "consult")
            .map(|d| {
                json!({
                    "agent_id":d.agent_id,"task_id":d.task_id,"question":d.text,
                    "result":d.result,"status":d.status
                })
            })
            .collect::<Vec<_>>();
        Ok(
            json!({"current":self.channel_row(source),"quoted":quoted,"recent":recent,"pending":pending,"agents":agents,"tasks":tasks,"consultations":consultations}),
        )
    }
}

#[derive(Deserialize)]
struct Action {
    kind: String,
    text: String,
    #[serde(default)]
    question_id: String,
    #[serde(default)]
    task_id: String,
    #[serde(default)]
    target_id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    mode: String,
}

impl Workspace {
    fn channel_delivery(
        &mut self,
        root: &Path,
        turn: &Turn,
        a: Action,
        stops: &mut Vec<(String, String)>,
    ) -> Result<Delivery, String> {
        let mut d = Delivery {
            kind: a.kind.clone(),
            text: a.text.trim().to_owned(),
            status: "queued".into(),
            ..Default::default()
        };
        if d.text.is_empty() {
            return Err("请提供本次行动的内容".into());
        }
        let mut target = a.target_id;
        let mut tid = a.task_id;
        let mut original = String::new();
        if !a.question_id.is_empty() {
            if !matches!(a.kind.as_str(), "answer" | "ask" | "consult" | "message") {
                return Err("该行动不能关联请示".into());
            }
            if !self
                .channel
                .entries
                .iter()
                .any(|e| e.question_id == a.question_id && e.sequence <= turn.visible)
            {
                return Err("请示不属于本轮可见范围".into());
            }
            let (m, p) = self
                .channel_question(&a.question_id)
                .ok_or("找不到普通请示")?;
            if p.status != "pending"
                || (!tid.is_empty() && tid != p.task_id)
                || (!target.is_empty() && target != m.identity())
            {
                return Err("请示已失效或目标不匹配".into());
            }
            original = p.detail.clone();
            tid = p.task_id.clone();
            target = m.identity().to_owned();
        }
        if !tid.is_empty() {
            let t = self
                .tasks
                .iter()
                .find(|t| t.id == tid && self.available_task(t, turn))
                .ok_or("任务已变化，请核对后重新安排")?;
            if !target.is_empty() && target != t.assignee_id {
                return Err("任务与接收人不一致".into());
            }
            target = t.assignee_id.clone();
        }
        let member = self.member(&target)?;
        if !member.owner_id.is_empty() || turn.sessions.get(&target) != Some(&member.session) {
            return Err("收件人或会话已变化".into());
        }
        d.agent_id = target.clone();
        d.task_id = tid.clone();
        match a.kind.as_str() {
            "answer" => {
                if a.question_id.is_empty() {
                    return Err("答复需要原请示编号".into());
                }
                let (_, result) = self.answer_approval(
                    COORDINATOR,
                    &json!({"id":a.question_id,"answer":d.text}),
                    false,
                )?;
                d.message_id = text(&result, "message_id");
            }
            "ask" | "consult" | "message" => {
                let body = match a.kind.as_str() {
                    "ask" => format!(
                        "用户在频道追问：{}\n原问题：{}\n请直接回答用户，不要把追问当成决定。回复将显示在频道。",
                        d.text, original
                    ),
                    "consult" => format!(
                        "频道协调者向你私下求证：{}\n{}\n仅回答所问事实或建议，不执行额外操作。",
                        d.text, original
                    ),
                    _ => d.text.clone(),
                };
                let mode = if a.kind == "message" && a.mode == "steer" {
                    "steer"
                } else {
                    "queue"
                };
                let result = self.agent_message(
                    root,
                    COORDINATOR,
                    &json!({"target_id":target,"task_id":tid,"text":body,"mode":mode}),
                )?;
                d.message_id = text(&result, "message_id");
                d.status = text(&result, "delivery_status");
            }
            "start" => {
                if !tid.is_empty() {
                    return Err("新任务不能覆盖已有任务".into());
                }
                let task = json!({
                    "target_id":target, "title":a.title, "goal":d.text,
                    "permission":"ask", "handoff":true
                });
                let r = self.assign(&self.main.clone(), &task, false, false, root)?;
                d.task_id = text(&r, "id");
                d.message_id = self
                    .member(&d.task_id)?
                    .queue
                    .last()
                    .ok_or("任务未入队")?
                    .id
                    .clone();
            }
            "stop" => {
                // The HTTP boundary requires direct workspace approval for stop/start.
                let (active, _) = self.stop_task_tree(&target, &tid, true, false)?;
                stops.extend(active);
                d.status = "stopping".into();
            }
            _ => return Err("未知频道操作".into()),
        }
        Ok(d)
    }
    // Called only with the coordinator turn's credential, inside one transactional edit.
    pub fn channel_commit(
        &mut self,
        root: &Path,
        args: &Value,
    ) -> Result<(Value, Vec<(String, String)>), String> {
        let (mid, turn, _) = self.channel_turn()?;
        let mid = mid.to_owned();
        let mut turn = turn.clone();
        let actions: Vec<Action> =
            serde_json::from_value(args["actions"].clone()).map_err(|e| e.to_string())?;
        let mut stops = vec![];
        let mut sent = vec![];
        let mut waiting = false;
        for action in actions {
            if action.kind == "say" {
                let mut e = Entry::new(&self.main, &action.text, self.sequence.wrapping_add(1));
                e.reply_to = turn.source.clone();
                self.channel.entries.push(e);
            } else {
                if action.kind == "consult" {
                    if turn.depth >= 4 {
                        return Err("咨询已达上限，请根据现有材料处理或向用户澄清".into());
                    }
                    waiting = true;
                }
                sent.push(self.channel_delivery(root, &turn, action, &mut stops)?);
            }
        }
        let source = self
            .channel
            .entries
            .iter_mut()
            .find(|e| e.id == turn.source)
            .ok_or("原发言不存在")?;
        let count = sent.len();
        source.deliveries.extend(sent);
        self.channel.turns.remove(&mid);
        if waiting {
            turn.depth += 1;
            self.channel
                .turns
                .insert(format!("wait:{}", turn.source), turn);
        }
        Ok((json!({"committed":true,"deliveries":count}), stops))
    }

    // Revising or retiring a task can discard queued inputs without ever
    // invoking finish. Never resume an old decision against a different task.
    pub fn reconcile_consultations(&mut self) {
        let mut cancelled = false;
        self.channel.turns.retain(|key, turn| {
            if !key.starts_with("wait:") {
                return true;
            }
            let Some(entry) = self
                .channel
                .entries
                .iter_mut()
                .find(|e| e.id == turn.source)
            else {
                return false;
            };
            let mut keep = true;
            for d in entry
                .deliveries
                .iter_mut()
                .filter(|d| d.kind == "consult" && d.status == "queued")
            {
                let member = if d.task_id.is_empty() {
                    self.members.get(&d.agent_id)
                } else {
                    self.tasks
                        .iter()
                        .find(|t| t.id == d.task_id && turn.tasks.get(&t.id) == Some(&t.revision))
                        .and_then(|t| {
                            self.members
                                .get(&t.id)
                                .or_else(|| self.members.get(&t.assignee_id))
                        })
                };
                if !member.is_some_and(|m| m.queue.iter().any(|q| q.id == d.message_id)) {
                    d.status = "superseded".into();
                    keep = false;
                    cancelled = true;
                }
            }
            keep
        });
        if cancelled && let Some(m) = self.members.get_mut(COORDINATOR) {
            m.error = "咨询关联的工作已变化，本次协调已停止，请核对后再发。".into();
        }
    }

    pub fn channel_finish(&mut self, aid: &str, q: &Input, reply: &str, status: &str) {
        if aid == COORDINATOR {
            if !matches!(status, "not_sent" | "unsent")
                && self.channel.turns.remove(&q.id).is_some()
                && status == "review"
            {
                let m = self.members.get_mut(aid).unwrap();
                m.error = "协调 Agent 未提交处理结果，本轮未派发。".into();
            }
            return;
        }
        let mut followups = vec![];
        let mut ready = vec![];
        for entry in &mut self.channel.entries {
            let mut consulted = false;
            for d in &mut entry.deliveries {
                if d.message_id != q.id && !q.joined.contains(&d.message_id) {
                    continue;
                }
                if self
                    .members
                    .get(aid)
                    .is_none_or(|m| m.identity() != d.agent_id)
                {
                    continue;
                }
                d.status = if status == "review" { "sent" } else { status }.into();
                if d.kind == "consult" {
                    d.result = reply.chars().take(4000).collect();
                    consulted = true;
                } else if d.kind == "ask" && status == "review" && !reply.is_empty() {
                    let mut e = Entry::new(&d.agent_id, reply, self.sequence.wrapping_add(1));
                    e.reply_to = entry.id.clone();
                    followups.push(e);
                }
            }
            if consulted
                && !entry
                    .deliveries
                    .iter()
                    .any(|d| d.kind == "consult" && d.status == "queued")
            {
                ready.push((entry.id.clone(), entry.text.clone()));
            }
        }
        self.channel.entries.extend(followups);
        for (source, body) in ready {
            if let Some(turn) = self.channel.turns.remove(&format!("wait:{source}")) {
                let mid = id();
                if let Some(m) = self.members.get_mut(COORDINATOR) {
                    m.enqueue(
                        mid.clone(),
                        format!(
                            "私下咨询已返回，请读取最新 channel_context 后接续处理原话：{body}"
                        ),
                        String::new(),
                        "agent",
                        source,
                        None,
                    );
                    self.channel.turns.insert(mid, turn);
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "channel_tests.rs"]
mod tests;
