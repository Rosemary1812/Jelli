use super::*;
use std::path::Path;

const MAX_CONSECUTIVE_AGENT_EXCHANGES: usize = 6;

fn resolve_target_member<'a>(
    workspace: &'a Workspace,
    args: &Value,
) -> Result<(&'a Member, Option<&'a Task>), String> {
    let task_id = text(args, "task_id");
    let session_id = text(args, "session_id");
    let target_id = text(args, "target_id");

    if !task_id.is_empty() {
        let task = workspace
            .tasks
            .iter()
            .find(|t| t.id == task_id)
            .ok_or_else(|| format!("未找到任务：{task_id}"))?;
        let exec = workspace.member(workspace.executor(task))?;
        return Ok((exec, Some(task)));
    }
    if !session_id.is_empty() {
        if let Some(task) = workspace.tasks.iter().find(|t| t.id == session_id) {
            return Ok((workspace.member(workspace.executor(task))?, Some(task)));
        }
        if let Some(member) = workspace.members.values().find(|m| m.session == session_id) {
            let task = if !member.owner_id.is_empty() {
                workspace.tasks.iter().find(|t| t.id == member.id)
            } else {
                None
            };
            return Ok((member, task));
        }
        if let Some(aid) = workspace.resolve_agent_filter(&session_id) {
            return Ok((workspace.member(&aid)?, None));
        }
        return Err(format!("未找到会话：{session_id}"));
    }
    if !target_id.is_empty() {
        let aid = workspace
            .resolve_agent_filter(&target_id)
            .ok_or_else(|| format!("未找到 Agent：{target_id}"))?;
        return Ok((workspace.member(&aid)?, None));
    }
    Err("请提供 target_id、session_id 或 task_id".into())
}

fn count_recent_agent_messages_since_user(member: &Member, peer_agent_id: &str) -> usize {
    let mut count = 0;
    for msg in member.messages.iter().rev() {
        if msg.role == "user" {
            break;
        }
        if msg.role == "agent" && msg.related_agent_id == peer_agent_id {
            count += 1;
        }
    }
    count
}

fn delivery_stage(status: &str) -> &'static str {
    match status {
        "queued" => "queued",
        "guiding" => "guiding",
        "sending" | "dispatching" => "delivering",
        "accepted" | "sent" | "guided" => "delivered",
        "deferred" => "deferred_to_next_turn",
        "paused" | "saved" => "paused",
        "failed" => "failed",
        "interrupted" | "cancelled" | "skipped" | "outdated" | "superseded" => "interrupted",
        "unconfirmed" => "unconfirmed",
        _ => "unknown",
    }
}

impl Member {
    // Only a standalone direct message changes the audience. A steer (including
    // a deferred continuation) or a task still owes its original recipient a result.
    pub(crate) fn exchange_sender(&self, q: &Input) -> Option<&str> {
        if q.assignment.is_some() || !q.parent.is_empty() || !q.joined.is_empty() {
            return None;
        }
        self.messages.iter().rev()
            .find(|m| m.id == q.id && m.exchange_to == self.identity() && !m.exchange_from.is_empty())
            .map(|m| m.exchange_from.as_str())
    }

    pub(crate) fn reply_envelope(&self, q: &Input) -> Message {
        let mut reply = Message::default();
        if let Some(sender) = self.exchange_sender(q) {
            reply.exchange_from = self.identity().to_owned();
            reply.exchange_to = sender.to_owned();
        }
        reply
    }

    pub(crate) fn message_user(&mut self, args: &Value) -> Result<Value, String> {
        let text = required(args, "text")?;
        if !self.queue.iter().any(|q| q.status == "sending" && self.exchange_sender(q).is_some()) {
            return Err("仅独立私信回合需要 message_user，其他回合请直接回复".into());
        }
        let mid = id();
        self.messages.push(Message {
            id: mid.clone(), role: "assistant".into(), text,
            status: "sent".into(), at: now(), ..Default::default()
        });
        Ok(json!({"message_id": mid}))
    }
}

impl Workspace {
    pub fn agent_message(&mut self, root: &Path, sender_aid: &str, args: &Value) -> Result<Value, String> {
        let raw_attachments: Vec<String> = args
            .get("attachments")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let content_raw = text(args, "text").trim().to_owned();
        if content_raw.is_empty() && raw_attachments.is_empty() {
            return Err("text 和 attachments 不能同时为空".into());
        }
        let mode = match args.get("mode").and_then(Value::as_str).unwrap_or("queue") {
            "queue" => model::SendMode::Queue,
            "steer" => model::SendMode::Steer,
            other => return Err(format!("未知的发送模式：{other}（仅支持 queue 或 steer）")),
        };
        let reply_to = text(args, "reply_to");
        let mid = {
            let raw = text(args, "id");
            if raw.is_empty() {
                id()
            } else if raw.starts_with("routine:") || raw.starts_with("reply:") {
                return Err("保留的消息编号前缀".into());
            } else {
                raw
            }
        };

        let sender = self.member(sender_aid)?;
        let sender_identity = sender.identity().to_owned();
        let sender_name = self
            .members
            .get(&sender_identity)
            .map(|m| m.settings.name.clone())
            .unwrap_or_else(|| sender.settings.name.clone());
        let sender_base = sender
            .effective_permission
            .map(|p| p.min(sender.permission))
            .unwrap_or(sender.permission);
        let sender_cap = sender
            .queue
            .iter()
            .find(|q| q.status == "sending")
            .and_then(|q| q.permission_cap)
            .map(|c| c.min(sender_base))
            .unwrap_or(sender_base);

        let (
            target_member_id,
            target_task_id,
            target_task_status,
            target_agent_id,
            target_agent_name,
            target_session,
        ) = {
            let (target, task) = resolve_target_member(self, args)?;
            if target.id == channel::COORDINATOR || target.id == sender_aid || (sender_aid != channel::COORDINATOR && task.is_none() && target.identity() == sender_identity) {
                return Err("不能通过 agent_message 给自己发送消息".into());
            }
            target.require_connection()?;
            let agent_id = target.identity().to_owned();
            let agent_name = self
                .members
                .get(&agent_id)
                .map(|m| m.settings.name.clone())
                .unwrap_or_default();
            (
                target.id.clone(),
                task.map(|t| t.id.clone()),
                task.map(|t| t.status.clone()),
                agent_id,
                agent_name,
                self.conversation_id(target, task).to_owned(),
            )
        };

        // Idempotency: if message ID already exists on target, return its current status
        // (checked before task-active guard so retries after task completion still return delivery status)
        if let Some(existing) = self
            .member(&target_member_id)?
            .messages
            .iter()
            .find(|m| m.id == mid)
        {
            let target_status = awareness::member_status(self.member(&target_member_id)?);
            return Ok(json!({
                "message_id": existing.id,
                "target_agent_id": target_agent_id,
                "target_agent_name": target_agent_name,
                "session_id": target_session,
                "task_id": target_task_id.unwrap_or_default(),
                "mode": if mode == model::SendMode::Steer { "steer" } else { "queue" },
                "delivery_status": existing.status,
                "delivery_stage": delivery_stage(&existing.status),
                "target_status": target_status,
                "waking": false,
                "deduplicated": true,
                "note": "该消息已发送，返回当前投递状态",
            }));
        }

        if let (Some(tid), Some(tstatus)) = (&target_task_id, &target_task_status)
            && !(sender_aid == channel::COORDINATOR && tstatus == "review")
            && !matches!(
                tstatus.as_str(),
                "queued" | "starting" | "running" | "waiting" | "approval"
            )
        {
            return Err(format!(
                "任务 {tid} 已处于 {tstatus} 状态，不能通过 agent_message 直接发送；如需继续请使用 task_continue，或发往目标 Agent 主会话"
            ));
        }

        // Loop protection: cap consecutive back-and-forth agent messages without user intervention
        let target_ref = self.member(&target_member_id)?;
        let recent_from_sender = count_recent_agent_messages_since_user(target_ref, &sender_identity);
        if sender_aid != channel::COORDINATOR && recent_from_sender >= MAX_CONSECUTIVE_AGENT_EXCHANGES {
            return Err(format!(
                "已触发防循环保护：在没有用户介入的情况下，已连续向 {target_agent_name} 发送 {recent_from_sender} 条跨 Agent 消息，请先向用户汇报现状"
            ));
        }

        let quoted = if reply_to.is_empty() {
            None
        } else {
            let m = target_ref
                .messages
                .iter()
                .find(|m| m.id == reply_to)
                .ok_or("引用消息不存在")?;
            Some((m.id.clone(), m.text.clone()))
        };

        let forwarded = self.resolve_forwarded_attachments(root, sender_aid, &raw_attachments)?;
        let content = if content_raw.is_empty() {
            format!("转发了 {} 个附件", forwarded.len())
        } else {
            content_raw
        };

        let header = if sender_aid == channel::COORDINATOR {
            "[来源：请示频道转达]".to_string()
        } else if mode == model::SendMode::Steer {
            format!("[来自 Agent {sender_name}（{sender_identity}）的即时补充]")
        } else {
            format!("[来自 Agent {sender_name}（{sender_identity}）的直接消息]")
        };
        let mut body = if let Some((qid, qtext)) = quoted {
            format!("{header}\n引用消息 [{qid}]：\n{qtext}\n\n{content}")
        } else {
            format!("{header}\n{content}")
        };
        if !forwarded.is_empty() {
            body.push_str("\n\n转发的原始附件（可用 attachment_read 查看图片或直接读取路径）：");
            for f in &forwarded {
                body.push_str(&format!(
                    "\n- `{}`（名称：{}，类型：{}，attachment_id：{}）",
                    f["path"].as_str().unwrap_or_default(),
                    f["name"].as_str().unwrap_or_default(),
                    f["kind"].as_str().unwrap_or_default(),
                    f["id"].as_str().unwrap_or_default(),
                ));
            }
        }

        let was_idle = awareness::member_status(target_ref) == "idle";
        let target_permission = target_ref.permission;
        let revision = target_task_id.as_deref()
            .and_then(|id| self.tasks.iter().find(|t| t.id == id))
            .map_or(0, |t| t.revision);
        let effective_cap = sender_cap.min(target_permission);

        let a = self.member_mut(&target_member_id)?;
        let active = a
            .queue
            .iter()
            .find(|q| {
                matches!(q.status.as_str(), "sending" | "queued")
                    && !q.id.starts_with("routine:")
                    && q.assignment.as_deref() == target_task_id.as_deref()
                    && a.engine_for(Some(q)).1 == a.session
            })
            // Never combine a third party's guidance with a private reply.
            .filter(|q| a.exchange_sender(q).is_none())
            .map(|q| q.id.clone());

        a.enqueue(
            mid.clone(),
            body,
            content,
            "agent",
            reply_to,
            target_task_id.clone(),
        );
        if let Some(msg) = a.messages.last_mut() {
            if sender_identity != target_agent_id {
                msg.exchange_from = sender_identity.clone();
                msg.exchange_to = target_agent_id.clone();
            }
            msg.related_agent_id = sender_identity;
            if !forwarded.is_empty() {
                msg.content.push(Presentation {
                    id: id(),
                    kind: "files".into(),
                    version: 1,
                    agent_id: target_agent_id.clone(),
                    session: target_session.clone(),
                    data: json!({"files": forwarded, "caption": "转发附件"}).to_string(),
                });
            }
        }
        if let Some(input) = a.queue.last_mut() {
            input.permission_cap = Some(effective_cap);
            input.revision = revision;
            if mode == model::SendMode::Steer
                && let Some(parent) = active.clone()
            {
                input.parent = parent;
                a.delivery(&mid, "guiding");
            }
        }

        let current_status = a
            .messages
            .iter()
            .find(|m| m.id == mid)
            .map(|m| m.status.clone())
            .unwrap_or_else(|| "queued".into());
        let target_status = awareness::member_status(a);
        let note = match (mode, active.is_some(), was_idle) {
            (model::SendMode::Steer, true, _) => {
                "目标会话正在运行，已作为即时补充注入当前回合（若内核不支持实时引导将自动转为下一轮执行）"
            }
            (model::SendMode::Steer, false, true) => {
                "目标会话当前空闲，已自动唤醒并立即执行"
            }
            (model::SendMode::Queue, true, _) => {
                "目标会话正在忙碌，消息已进入排队，将在当前工作完成后按序执行"
            }
            (_, false, true) => "目标会话当前空闲，已自动唤醒并开始处理消息",
            _ => "消息已加入目标会话队列",
        };

        Ok(json!({
            "message_id": mid,
            "target_agent_id": target_agent_id,
            "target_agent_name": target_agent_name,
            "session_id": target_session,
            "task_id": target_task_id.unwrap_or_default(),
            "mode": if mode == model::SendMode::Steer { "steer" } else { "queue" },
            "delivery_status": current_status,
            "delivery_stage": delivery_stage(&current_status),
            "target_status": target_status,
            "waking": was_idle,
            "deduplicated": false,
            "forwarded_attachments": forwarded.len(),
            "note": note,
        }))
    }

    pub fn agent_message_status(&self, args: &Value) -> Result<Value, String> {
        let mid = required(args, "message_id")?;
        let (target, task) = resolve_target_member(self, args)?;
        let pos = target
            .messages
            .iter()
            .position(|m| m.id == mid)
            .ok_or_else(|| format!("未找到消息：{mid}"))?;
        let msg = &target.messages[pos];

        // The runtime keys each assistant message to the input that drove the turn.
        // Adjacent queued inputs may both precede the first assistant response.
        let turn = target.agent_turns.get(&mid).unwrap_or(&mid);
        let first = format!("reply:{turn}");
        let reply = target.messages[pos + 1..]
            .iter()
            .rev()
            .find(|m| {
                m.role == "assistant"
                    && m.status != "outdated"
                    && (m.id == first
                        || m.id.strip_prefix("reply:part:")
                            .and_then(|part| part.split_once(':'))
                            .is_some_and(|(_, input)| input == turn))
            })
            .map(|m| {
                json!({
                    "id": m.id,
                    "text": m.text,
                    "at": m.at,
                    "status": m.status,
                    "status_detail": m.status_detail,
                })
            });

        let target_agent_id = target.identity();
        let target_agent_name = self
            .members
            .get(target_agent_id)
            .map(|m| m.settings.name.as_str())
            .unwrap_or_default();

        Ok(json!({
            "message_id": msg.id,
            "target_agent_id": target_agent_id,
            "target_agent_name": target_agent_name,
            "session_id": self.conversation_id(target, task),
            "task_id": task.map(|t| t.id.as_str()).unwrap_or(""),
            "delivery_status": msg.status,
            "delivery_stage": delivery_stage(&msg.status),
            "status_detail": msg.status_detail,
            "target_status": awareness::member_status(target),
            "reply": reply,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_pair() -> (tempfile::TempDir, Workspace, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        {
            let m = w.member_mut(&star).unwrap();
            m.settings.name = "小星".into();
            m.settings.kernel = "pi".into();
            m.permission = model::Permission::Ask;
        }
        let mush = text(
            &w.create(&star, &json!({"name": "Mushroom", "kernel": "codex"}))
                .unwrap(),
            "id",
        );
        w.member_mut(&mush).unwrap().permission = model::Permission::Full;
        (dir, w, star, mush)
    }

    #[test]
    fn direct_message_wakes_idle_agent_sets_source_and_enforces_permission_ceiling() {
        let (dir, mut w, star, mush) = setup_pair();
        let res = w
            .agent_message(
                dir.path(),
                &star,
                &json!({"target_id": "Mushroom", "text": "问问你还差什么？"}),
            )
            .unwrap();
        assert_eq!(res["target_agent_id"], mush);
        assert_eq!(res["waking"], true);
        assert_eq!(res["delivery_status"], "queued");

        let target = w.member(&mush).unwrap();
        assert_eq!(target.messages.len(), 1);
        assert_eq!(target.messages[0].role, "agent");
        assert_eq!(target.messages[0].related_agent_id, star);
        assert_eq!(target.messages[0].text, "问问你还差什么？");
        // Model-visible input carries explicit sender source
        assert!(target.queue[0].text.contains("来自 Agent 小星"));
        // Permission ceiling cannot exceed sender (Ask < Full)
        assert!(target.queue[0].permission_cap == Some(model::Permission::Ask));
    }

    #[test]
    fn private_reply_and_explicit_user_report_keep_their_audiences_on_reload() {
        let (dir, mut w, star, mush) = setup_pair();
        let query = json!({"target_id": mush, "message_id": "dm"});
        w.agent_message(dir.path(), &star, &json!({
            "target_id": mush, "text": "核对时间", "id": "dm"
        })).unwrap();
        let m = w.member_mut(&mush).unwrap();
        m.delivery("dm", "sending");
        let q = m.queue[0].clone();
        m.message_user(&json!({"text": "已为你安排提醒"})).unwrap();
        assert!(w.agent_message_status(&query).unwrap()["reply"].is_null());
        w.chat(&mush, "user".into(), "查天气".into(), String::new(),
            String::new(), model::SendMode::Steer).unwrap();
        w.finish(&mush, &q, "时间已核对", "review", "");
        let mut restored: Workspace = serde_json::from_value(json!(w)).unwrap();
        assert_eq!(restored.agent_message_status(&query).unwrap()["reply"]["text"], "时间已核对");
        assert!(restored.member(&star).unwrap().queue.is_empty());
        let m = restored.member_mut(&mush).unwrap();
        assert_eq!(m.messages[0].exchange_from, star);
        assert_eq!(m.messages[0].exchange_to, mush);
        assert_eq!(m.messages[1].text, "已为你安排提醒");
        assert!(m.messages[1].exchange_to.is_empty());
        let reply = m.messages.last().unwrap();
        assert_eq!(reply.exchange_from, mush);
        assert_eq!(reply.exchange_to, star);
        assert_eq!(m.queue[0].id, "user");
        assert!(m.queue[0].parent.is_empty());
        assert!(m.message_user(&json!({"text": "重复"})).is_err());
    }

    #[test]
    fn third_party_cannot_steer_another_agents_private_turn() {
        let (dir, mut w, star, mush) = setup_pair();
        let third = text(&w.create(&star, &json!({"name":"C", "kernel":"pi"})).unwrap(), "id");
        w.agent_message(dir.path(), &star, &json!({
            "target_id": mush, "text": "第一个请求", "id": "one"
        })).unwrap();
        let m = w.member_mut(&mush).unwrap();
        m.delivery("one", "sending");
        let first = m.queue[0].clone();
        let result = w.agent_message(dir.path(), &third, &json!({
            "target_id": mush, "text": "第二个请求", "id": "two", "mode": "steer"
        })).unwrap();
        assert_eq!(result["delivery_status"], "queued");
        w.finish(&mush, &first, "第一条回复", "review", "");
        let m = w.member_mut(&mush).unwrap();
        assert_eq!(m.messages.last().unwrap().exchange_to, star);
        m.delivery("two", "sending");
        let second = m.queue[0].clone();
        assert!(second.parent.is_empty());
        w.finish(&mush, &second, "第二条回复", "review", "");
        assert_eq!(w.member(&mush).unwrap().messages.last().unwrap().exchange_to, third);
    }

    #[test]
    fn steer_attaches_to_running_turn_while_queue_waits_in_line() {
        let (dir, mut w, star, mush) = setup_pair();
        // Simulate Mushroom actively running a turn
        {
            let m = w.member_mut(&mush).unwrap();
            m.enqueue("turn-1".into(), "开发登录".into(), "开发登录".into(), "user", String::new(), None);
            m.delivery("turn-1", "sending");
            m.in_flight = true;
            m.status = "running".into();
        }

        // Queue mode does not interrupt
        let q_res = w
            .agent_message(
                dir.path(),
                &star,
                &json!({"target_id": mush, "text": "做完后发我总结", "mode": "queue"}),
            )
            .unwrap();
        assert_eq!(q_res["delivery_status"], "queued");
        assert_eq!(q_res["delivery_stage"], "queued");

        // Steer mode attaches to active turn-1 with status "guiding"
        let s_res = w
            .agent_message(
                dir.path(),
                &star,
                &json!({"target_id": mush, "text": "先别改数据库，其他继续", "mode": "steer"}),
            )
            .unwrap();
        assert_eq!(s_res["delivery_status"], "guiding");
        assert_eq!(s_res["delivery_stage"], "guiding");

        let target = w.member(&mush).unwrap();
        let steer_input = target
            .queue
            .iter()
            .find(|q| q.id == s_res["message_id"].as_str().unwrap())
            .unwrap();
        assert_eq!(steer_input.parent, "turn-1");
        assert!(steer_input.text.contains("即时补充"));
        let target = w.member_mut(&mush).unwrap();
        target.delivery(s_res["message_id"].as_str().unwrap(), "guided");
        let turn = target.queue[0].clone();
        w.finish(&mush, &turn, "已按补充执行", "review", "");
        assert!(w.member(&mush).unwrap().messages.last().unwrap().exchange_to.is_empty());
        let status = |mid: &Value| w.agent_message_status(&json!({
            "target_id": mush, "message_id": mid
        })).unwrap();
        assert_eq!(status(&s_res["message_id"])["reply"]["text"], "已按补充执行");
        assert!(status(&q_res["message_id"])["reply"].is_null());
    }

    #[test]
    fn loop_breaker_and_idempotency_protect_agent_messaging() {
        let (dir, mut w, star, mush) = setup_pair();
        let first = w
            .agent_message(
                dir.path(),
                &star,
                &json!({"target_id": mush, "id": "msg-fixed", "text": "第 1 条"}),
            )
            .unwrap();
        let dup = w
            .agent_message(
                dir.path(),
                &star,
                &json!({"target_id": mush, "id": "msg-fixed", "text": "第 1 条"}),
            )
            .unwrap();
        assert_eq!(first["message_id"], dup["message_id"]);
        assert_eq!(dup["deduplicated"], true);
        assert_eq!(w.member(&mush).unwrap().messages.len(), 1);

        // Send 5 more (reaching 6 total without user intervention)
        for i in 2..=6 {
            w.agent_message(dir.path(), &star, &json!({"target_id": mush, "text": format!("第 {i} 条")}))
                .unwrap();
        }
        // 7th consecutive message triggers loop protection
        let err = w
            .agent_message(dir.path(), &star, &json!({"target_id": mush, "text": "第 7 条"}))
            .unwrap_err();
        assert!(err.contains("防循环保护"), "{err}");

        let second = w.member(&mush).unwrap().messages[1].id.clone();
        // Status query returns delivery status & reply when present
        w.member_mut(&mush).unwrap().messages.push(Message {
            id: "reply:msg-fixed".into(),
            role: "assistant".into(),
            text: "收到，还差单测".into(),
            status: "sent".into(),
            at: "1700000200".into(),
            ..Default::default()
        });
        let st = w
            .agent_message_status(&json!({"target_id": mush, "message_id": "msg-fixed"}))
            .unwrap();
        assert_eq!(st["reply"]["text"], "收到，还差单测");
        let query = json!({"target_id": mush, "message_id": second});
        let waiting = w.agent_message_status(&query).unwrap();
        assert_eq!(waiting["delivery_status"], "queued");
        assert!(waiting["reply"].is_null());
        let m = w.member_mut(&mush).unwrap();
        m.delivery(&second, "sending");
        m.messages.push(Message {
            id: format!("reply:part:example:{second}"),
            role: "assistant".into(),
            text: "第二条回复".into(),
            status: "sent".into(),
            ..Default::default()
        });
        assert_eq!(w.agent_message_status(&query).unwrap()["reply"]["text"], "第二条回复");
    }

    #[test]
    fn review_fixes_enforce_effective_permission_task_guards_and_deferred_agent_steer() {
        let (dir, mut w, star, mush) = setup_pair();
        // SEC_0001: downgraded effective_permission (Ask < Auto) caps forwarded message
        w.member_mut(&star).unwrap().permission = model::Permission::Auto;
        w.member_mut(&star).unwrap().effective_permission = Some(model::Permission::Ask);
        w.agent_message(dir.path(), &star, &json!({"target_id": mush, "text": "受限请求"}))
            .unwrap();
        assert!(w.member(&mush).unwrap().queue[0].permission_cap == Some(model::Permission::Ask));
        w.member_mut(&mush).unwrap().queue.clear();
        w.member_mut(&mush).unwrap().messages.clear();

        // BUG_0002 & BUG_0003: completed task is rejected; active task only steers its own turn
        let ws_dir = dir.path().join("proj");
        fs::create_dir_all(&ws_dir).unwrap();
        w.member_mut(&mush).unwrap().settings.workspace = ws_dir.to_string_lossy().into_owned();
        let tid = text(
            &w.assign(
                &star,
                &json!({"title": "后端开发", "goal": "实现接口", "target_id": mush}),
                false,
                false,
                dir.path(),
            )
            .unwrap(),
            "id",
        );
        // Simulate another unrelated turn currently running ahead of task `tid`
        {
            let m = w.member_mut(&mush).unwrap();
            m.enqueue("other-turn".into(), "主会话任务".into(), "主会话任务".into(), "user", String::new(), None);
            m.delivery("other-turn", "sending");
            m.queue.rotate_right(1);
        }
        let steer_task = w
            .agent_message(
                dir.path(),
                &star,
                &json!({"task_id": tid, "text": "只改接口", "mode": "steer"}),
            )
            .unwrap();
        assert_eq!(steer_task["session_id"], w.member(&tid).unwrap().session);
        let q_item = w
            .member(&tid)
            .unwrap()
            .queue
            .iter()
            .find(|q| q.id == steer_task["message_id"].as_str().unwrap())
            .unwrap();
        // Must NOT attach to unrelated `other-turn`
        assert_ne!(q_item.parent, "other-turn");

        // Completed task rejects agent_message
        w.tasks[0].status = "completed".into();
        let err = w
            .agent_message(dir.path(), &star, &json!({"task_id": tid, "text": "追问"}))
            .unwrap_err();
        assert!(err.contains("task_continue"), "{err}");

        // BUG_0004: deferred agent steer degrades to queued next-turn execution instead of stalling paused
        let m = w.member_mut(&mush).unwrap();
        m.queue.clear();
        m.messages.clear();
        m.status = "running".into();
        m.enqueue("parent-t".into(), "原任务".into(), "原任务".into(), "user", String::new(), None);
        m.delivery("parent-t", "sending");
        let turn = m.queue[0].clone();
        m.enqueue("steer-a".into(), "补充".into(), "补充".into(), "agent", String::new(), None);
        m.queue.last_mut().unwrap().parent = "parent-t".into();
        m.delivery("steer-a", "deferred");
        m.finish_guidance(&turn, "review");
        assert_eq!(m.queue[0].id, "steer-a");
        assert_eq!(m.queue[0].status, "queued");
    }
}
