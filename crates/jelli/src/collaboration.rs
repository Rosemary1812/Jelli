use super::*;
use crate::model::Workspace;
use serde_json::{Value, json};
use std::path::Path;

fn is_sensitive_approval(a: &Approval) -> bool {
    // Only structured `task_question` prompts with category "question" can be answered by a superior Agent.
    // All engine/workspace tool permission prompts and any "sensitive" question require the user directly.
    if a.method != "task_question" {
        return true;
    }
    if a.category.eq_ignore_ascii_case("sensitive") {
        return true;
    }
    !a.category.eq_ignore_ascii_case("question")
}

impl App {
    pub(super) fn edit_profile(&self, caller: &str, args: &Value) -> Result<Value, String> {
        let reset = match args.get("avatar_reset") {
            None => false,
            Some(value) => value.as_bool().ok_or("avatar_reset 必须是布尔值")?,
        };
        let file = args.get("avatar_path").is_some();
        let attachment = args.get("avatar_attachment_id").is_some();
        if (file && attachment) || (reset && (file || attachment)) {
            return Err("请只指定一种头像操作：avatar_path、avatar_attachment_id 或 avatar_reset".into());
        }
        if !file && !attachment {
            return self.edit(|w| w.update_agent_profile(&self.root, caller, args, reset.then_some("")));
        }

        // Decode and resize outside the database lock. The source is never retained.
        let source = self.db.lock().unwrap().state.profile_image_source(&self.root, caller, args)?;
        let image = jelli::avatar::decode(&source)?;
        let (width, height) = (image.width(), image.height());
        let side = width.min(height);
        let photo = jelli::avatar::crop(image, (width - side) / 2, (height - side) / 2, side)?;
        let id = Uuid::new_v4().to_string();
        let path = self.avatar_path(&id).ok_or("头像目录不可用")?;
        let dir = self.root.join("avatars");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        photo.write_to(&mut temp, image::ImageFormat::Png).map_err(|e| e.to_string())?;
        temp.persist_noclobber(&path).map_err(|e| e.to_string())?;
        let result = self.edit(|w| w.update_agent_profile(&self.root, caller, args, Some(&id)));
        if result.is_err() {
            let _ = fs::remove_file(path);
        }
        result
    }
}

impl Workspace {
    /// Edit the caller's own latest completed assistant reply (or an explicit message_id owned by caller),
    /// preserving the prior text in `edit_history` and stamping `edited_at`.
    pub fn edit_message(&mut self, caller: &str, args: &Value) -> Result<Value, String> {
        let new_text = args
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请提供修改后的回复内容 text")?
            .to_owned();
        let reason = args
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let requested_id = args
            .get("message_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        let member = self.member_mut(caller)?;
        let idx = if let Some(ref mid) = requested_id {
            let pos = member
                .messages
                .iter()
                .position(|m| m.id == *mid)
                .ok_or("找不到可编辑的消息，仅支持编辑当前会话中自己发出的回复")?;
            let m = &member.messages[pos];
            if m.role != "assistant" || m.id.starts_with("question:") {
                return Err("只能编辑自己发出的助手回复，不能修改用户、任务提问或其他来源的消息".into());
            }
            if matches!(m.status.as_str(), "streaming" | "sending" | "queued") {
                return Err("正在生成或排队中的消息暂不能编辑".into());
            }
            pos
        } else {
            member
                .messages
                .iter()
                .rposition(|m| {
                    m.role == "assistant"
                        && !m.id.starts_with("question:")
                        && !matches!(m.status.as_str(), "streaming" | "sending" | "queued")
                })
                .ok_or("当前会话没有可编辑的上一条回复")?
        };

        let ts = now();
        let msg = &mut member.messages[idx];
        if msg.text == new_text {
            return Ok(json!({
                "message_id": msg.id,
                "edited": !msg.edited_at.is_empty(),
                "edited_at": msg.edited_at,
                "revision_count": msg.edit_history.len(),
                "unchanged": true,
            }));
        }
        let prior = msg.text.clone();
        msg.edit_history.push(MessageRevision {
            text: prior,
            edited_at: ts.clone(),
            reason,
        });
        msg.text = new_text;
        msg.edited_at = ts.clone();
        let mid = msg.id.clone();
        let rev_count = msg.edit_history.len();
        member.last_active_at = ts.clone();

        Ok(json!({
            "message_id": mid,
            "edited": true,
            "edited_at": ts,
            "revision_count": rev_count,
        }))
    }

    fn resolve_main_agent_id(&self, raw: &str) -> Result<String, String> {
        if let Some(m) = self.members.get(raw)
            && m.owner_id.is_empty()
        {
            return Ok(m.id.clone());
        }
        let matches: Vec<&str> = self
            .members
            .values()
            .filter(|m| m.owner_id.is_empty() && m.settings.name == raw)
            .map(|m| m.id.as_str())
            .collect();
        match matches.as_slice() {
            [only] => Ok((*only).to_owned()),
            [] => Err(format!("找不到主 Agent「{raw}」")),
            _ => Err(format!("存在多个名为「{raw}」的 Agent，请改用 agent_id")),
        }
    }

    /// Update a main Agent's identity (name, avatar/mascot, color/tint, bio, duty, preferences)
    /// while preserving its id, session, chat history, and MEMORY.md.
    pub fn update_agent_profile(
        &mut self,
        root: &Path,
        caller: &str,
        args: &Value,
        avatar_id: Option<&str>,
    ) -> Result<Value, String> {
        let target_raw = args
            .get("agent_id")
            .or_else(|| args.get("target_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let target_id = if let Some(raw) = target_raw {
            self.resolve_main_agent_id(raw)?
        } else {
            self.member(caller)?.identity().to_owned()
        };

        let new_name = args
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_owned);
        if let Some(ref n) = new_name {
            if n.is_empty() {
                return Err("Agent 名称不能为空".into());
            }
            if self
                .members
                .values()
                .any(|m| m.owner_id.is_empty() && m.id != target_id && m.settings.name == *n)
            {
                return Err("已有同名 Agent".into());
            }
        }

        let bio = args
            .get("bio")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_owned);
        let duty = args
            .get("duty")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_owned);
        let preferences = args
            .get("preferences")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_owned);

        let field = |key: &str, alias: &str| {
            [key, alias].into_iter().find(|k| args.get(*k).is_some())
                .map(|k| required(args, k)).transpose()
        };
        let mascot = field("mascot", "avatar")?;
        let tint = field("tint", "color")?;

        let mut updated_fields: Vec<&str> = Vec::new();
        {
            let member = self.member_mut(&target_id)?;
            if !member.owner_id.is_empty() {
                return Err("只能修改主 Agent 的身份信息，不能修改后台任务会话".into());
            }
            if let Some(ref n) = new_name {
                member.settings.name = n.clone();
                updated_fields.push("name");
            }
            if let Some(ref d) = duty {
                member.settings.duty = d.clone();
                updated_fields.push("duty");
            }
            if let Some(id) = avatar_id {
                id.clone_into(&mut member.avatar_id);
                updated_fields.push("avatar_id");
            }
            if mascot.is_some() {
                updated_fields.push("mascot");
            }
            if tint.is_some() {
                updated_fields.push("tint");
            }
            member.patch_appearance(mascot, tint)?;
        }
        if bio.is_some() {
            updated_fields.push("bio");
        }
        if preferences.is_some() {
            updated_fields.push("preferences");
        }
        if updated_fields.is_empty() {
            return Err("请至少提供一个要修改的字段（name / mascot / avatar / tint / color / duty / bio / preferences）".into());
        }

        let member_snapshot = self.member(&target_id)?.clone();
        documents::update_profile(
            root,
            &member_snapshot,
            bio.as_deref(),
            duty.as_deref(),
            preferences.as_deref(),
        )?;
        let (eff_duty, eff_bio) = documents::profile_summary(root, &member_snapshot);

        Ok(json!({
            "agent_id": target_id,
            "name": member_snapshot.settings.name,
            "avatar_id": member_snapshot.avatar_id,
            "mascot": member_snapshot.mascot,
            "tint": member_snapshot.tint,
            "duty": eff_duty,
            "bio": eff_bio,
            "updated_fields": updated_fields,
        }))
    }

    /// Allow a task session to post a structured question (with optional choices & sensitive flag)
    /// that surfaces as a pending Approval for its superior Agent or the user.
    pub fn task_ask(&mut self, caller: &str, args: &Value) -> Result<Value, String> {
        let question = args
            .get("question")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请提供提问内容 question")?
            .to_owned();
        let options: Vec<String> = args
            .get("options")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let sensitive = args
            .get("sensitive")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let requested_task = args
            .get("task_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let inferred_task = {
            let m = self.member(caller)?;
            if m.status == "stopping" {
                return Err("回合正在停止，无法发起新的提问".into());
            }
            if !m.owner_id.is_empty() {
                Some(m.id.clone())
            } else {
                m.queue
                    .iter()
                    .find(|q| q.status == "sending")
                    .and_then(|q| q.assignment.clone())
            }
        };
        let task_id = match requested_task {
            Some(ref tid) => {
                let Some(t) = self.tasks.iter().find(|t| t.id == *tid) else {
                    return Err(format!("找不到指定的任务 {tid}"));
                };
                if self.executor(t) != caller {
                    return Err("只能为当前会话正在执行的任务发起提问，不能关联其他会话的任务".into());
                }
                tid.clone()
            }
            None => inferred_task.unwrap_or_default(),
        };
        let task_revision = if !task_id.is_empty() {
            self.members
                .get(caller)
                .and_then(|m| {
                    m.queue
                        .iter()
                        .find(|q| q.status == "sending" && q.assignment.as_deref() == Some(task_id.as_str()))
                        .map(|q| q.revision)
                        .filter(|&r| r > 0)
                })
                .or_else(|| self.tasks.iter().find(|t| t.id == task_id).map(|t| t.revision))
                .unwrap_or(0)
        } else {
            0
        };

        let aid = id();
        let category = if sensitive { "sensitive" } else { "question" };
        let task_depth = self
            .tasks
            .iter()
            .find(|t| t.id == task_id)
            .map(|t| t.event_chain_depth.min(u8::MAX as u32) as u8)
            .unwrap_or(0);
        let chain_depth = self.active_event_chain_depth(caller).max(task_depth);
        let approval = Approval {
            id: aid.clone(),
            task_id: task_id.clone(),
            method: "task_question".into(),
            detail: question.clone(),
            status: "pending".into(),
            category: category.into(),
            options: options.clone(),
            answer: String::new(),
            answered_by: String::new(),
            task_revision,
            event_chain_depth: chain_depth as u32,
        };
        let source_identity = self.member(caller)?.identity().to_owned();
        let identity_id = source_identity.clone();
        let task_title = if !task_id.is_empty() {
            self.tasks
                .iter()
                .find(|t| t.id == task_id)
                .map(|t| t.title.clone())
                .unwrap_or_default()
        } else {
            String::new()
        };
        let member = self.member_mut(caller)?;
        if let Some(turn) = member.queue.iter_mut().find(|q| q.status == "sending") {
            turn.question_ids.push(aid.clone());
        }
        member.approvals.push(approval);
        let ts = now();
        member.last_active_at = ts.clone();

        // Post the question directly as a normal chat message in the owner's main session
        // instead of surfacing a binary approval card in the desktop UI.
        let mut chat_text = if !task_title.is_empty() {
            format!("【任务提问 · {task_title}】\n{question}")
        } else {
            question.clone()
        };
        if !options.is_empty() {
            chat_text.push_str("\n\n可选项：");
            for (idx, opt) in options.iter().enumerate() {
                chat_text.push_str(&format!("\n{}. {opt}", idx + 1));
            }
        }
        if sensitive {
            chat_text.push_str("\n（敏感操作：请引用回复本消息以确认或拒绝）");
        }
        let owner = self.member_mut(&identity_id)?;
        owner.messages.push(Message {
            id: format!("question:{aid}"),
            role: "assistant".into(),
            text: chat_text,
            status: "sent".into(),
            at: ts.clone(),
            related_agent_id: caller.to_owned(),
            related_task_id: task_id.clone(),
            ..Default::default()
        });
        owner.last_active_at = ts;
        let published = self.channel_enabled && !sensitive && args["channel"] == true;
        if published {
            self.publish_question(&source_identity, &question, &aid);
        }

        self.dispatch_event_internal(
            None,
            "approval_pending",
            &source_identity,
            &task_id,
            json!({"approval_id": aid, "category": category}),
            &format!("approval_pending:{aid}"),
            chain_depth,
        );

        Ok(json!({
            "approval_id": aid,
            "task_id": task_id,
            "category": category,
            "question": question,
            "channel": published,
            "options": options,
            "status": "pending",
        }))
    }

    /// Check whether `caller` is the direct requester or an ancestor superior of `task_id`.
    /// Prevents a task from answering its own questions or a sibling background task from
    /// impersonating the shared main owner.
    fn is_superior_of(&self, caller: &str, task_id: &str) -> bool {
        if caller == task_id {
            return false;
        }
        let Ok(caller_member) = self.member(caller) else {
            return false;
        };
        let caller_is_main = caller_member.owner_id.is_empty();
        let mut cur = task_id;
        for _ in 0..32 {
            let Some(t) = self.tasks.iter().find(|t| t.id == cur) else {
                return false;
            };
            if t.handoff {
                return caller_is_main && t.assignee_id == caller;
            }
            if !t.parent_id.is_empty() && t.parent_id == caller {
                return true;
            }
            if caller_is_main && t.requester_id == caller {
                return true;
            }
            if t.parent_id.is_empty() {
                return false;
            }
            cur = &t.parent_id;
        }
        false
    }

    /// Answer a pending child-session question/approval on behalf of a superior Agent (or user).
    /// Sensitive operations are strictly reserved for the user and rejected for Agent callers.
    pub fn answer_approval(
        &mut self,
        caller: &str,
        args: &Value,
        user: bool,
    ) -> Result<(Option<(String, String, String)>, Value), String> {
        let approval_id = args
            .get("id")
            .or_else(|| args.get("approval_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请提供待确认/提问 ID")?
            .to_owned();
        // Locate target member + approval
        let (target_member_id, approval_idx) = self
            .members
            .iter()
            .find_map(|(mid, m)| {
                m.approvals
                    .iter()
                    .position(|a| a.id == approval_id)
                    .map(|idx| (mid.clone(), idx))
            })
            .ok_or("找不到对应的待确认或提问记录")?;

        let approval_snap = self.members[&target_member_id].approvals[approval_idx].clone();
        if approval_snap.status != "pending" {
            return Err(format!("该确认已处理（当前状态：{}）", approval_snap.status));
        }

        if !user {
            if is_sensitive_approval(&approval_snap) {
                return Err("该确认涉及敏感操作，必须由用户本人确认".into());
            }
            let tid = if !approval_snap.task_id.is_empty() {
                approval_snap.task_id.as_str()
            } else {
                target_member_id.as_str()
            };
            // The channel validates the originating user turn and the specific
            // visible question. It never acquires user approval authority.
            if caller != channel::COORDINATOR && !self.is_superior_of(caller, tid) {
                return Err("只有有权限的上级 Agent 才能代答该子会话的提问".into());
            }
        }

        let is_question = approval_snap.method == "task_question"
            || approval_snap.category.eq_ignore_ascii_case("question");
        let decision = match args["decision"].as_str().map(str::trim) {
            Some("acceptForSession") => {
                if approval_snap.method != "confirm"
                    || !approval_snap.options.iter().any(|o| o == "acceptForSession")
                {
                    return Err("该请求不支持会话授权".into());
                }
                "acceptForSession"
            }
            Some(s) if matches!(s.to_ascii_lowercase().as_str(),
                "decline" | "reject" | "deny" | "no" | "cancel") => "decline",
            Some(s) if s.eq_ignore_ascii_case("accept") => {
                if !approval_snap.allows_once() {
                    return Err("该请求不支持单次授权".into());
                }
                "accept"
            }
            // Task answers may omit the decision. A tool permission never defaults to yes.
            _ if is_question => "accept",
            _ => return Err("无效选择".into()),
        };
        let caller_name = if user {
            "用户".to_owned()
        } else {
            let id_str = self.member(caller)?.identity().to_owned();
            self.member(&id_str)
                .map(|m| m.settings.name.clone())
                .unwrap_or(id_str)
        };
        let answered_by = if user {
            "user".to_owned()
        } else {
            self.member(caller)?.identity().to_owned()
        };

        let effective_answer = args["answer"].as_str()
            .map(str::trim)
            .filter(|answer| is_question && !answer.is_empty())
            .unwrap_or(decision)
            .to_owned();
        let matched_option = approval_snap.options.iter().any(|o| o == &effective_answer);

        let mut enqueue_revision = 0u32;
        if is_question && !approval_snap.task_id.is_empty() {
            let Some(t) = self.tasks.iter().find(|t| t.id == approval_snap.task_id) else {
                return Err("提问关联的任务已不存在".into());
            };
            if matches!(t.status.as_str(), "completed" | "cancelled" | "failed" | "unknown") {
                return Err(format!("关联任务已结束（{}），旧提问不能再重新打开任务", t.status));
            }
            if approval_snap.task_revision != 0 && t.revision != approval_snap.task_revision {
                return Err("关联任务已进入新版本要求，旧版本提问已失效".into());
            }
            enqueue_revision = t.revision;
        }

        {
            let m = self.member_mut(&target_member_id)?;
            let a = &mut m.approvals[approval_idx];
            a.status = if is_question { "answered" } else { decision }.to_owned();
            a.answer = effective_answer.clone();
            a.answered_by = answered_by.clone();
            m.last_active_at = now();
        }

        let mut runtime_ctrl = None;
        let mut message_id = None;
        if is_question {
            let assignment = if !approval_snap.task_id.is_empty() {
                Some(approval_snap.task_id.clone())
            } else {
                None
            };
            let msg_id = id();
            message_id = Some(msg_id.clone());
            let header = if caller == channel::COORDINATOR {
                "[来源：请示频道转达]".to_owned()
            } else if user {
                "[来源：用户答复]".to_owned()
            } else {
                format!("[来源：上级代答 · {caller_name}]")
            };
            let prompt = format!(
                "{header}\n针对提问「{}」的答复：\n{}",
                approval_snap.detail, effective_answer
            );
            // The user's quoted answer already lives in the owner's chat.
            // Its internal continuation has no agent sender or visible prose.
            let visible = if user { String::new() } else { prompt.clone() };
            let m = self.member_mut(&target_member_id)?;
            m.enqueue(
                msg_id.clone(),
                prompt,
                visible,
                "agent",
                String::new(),
                assignment,
            );
            if let Some(last) = m.messages.last_mut() {
                if !user { last.related_agent_id = answered_by.clone(); }
                last.related_task_id = approval_snap.task_id.clone();
            }
            let chain_depth = approval_snap.event_chain_depth.min(u8::MAX as u32) as u8;
            if let Some(last_q) = m.queue.last_mut() {
                if caller == channel::COORDINATOR { last_q.permission_cap = Some(model::Permission::Ask); }
                last_q.revision = enqueue_revision;
                last_q.event_chain_depth = chain_depth;
            }
        } else {
            runtime_ctrl = Some((target_member_id.clone(), approval_id.clone(), decision.to_owned()));
        }

        let ans_depth = approval_snap.event_chain_depth.min(u8::MAX as u32) as u8;
        self.dispatch_event_internal(
            None,
            "approval_answered",
            &answered_by,
            &approval_snap.task_id,
            json!({"approval_id": approval_id, "answered_by": answered_by, "method": approval_snap.method}),
            &format!("approval_answered:{approval_id}"),
            ans_depth,
        );

        Ok((
            runtime_ctrl,
            json!({
                "approval_id": approval_id,
                "task_id": approval_snap.task_id,
                "status": if is_question { "answered" } else if decision == "decline" { "declined" } else { "accepted" },
                "answer": effective_answer,
                "answered_by": answered_by,
                "message_id": message_id,
                "matched_option": matched_option,
            }),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Permission, Workspace};
    use serde_json::json;

    #[test]
    fn message_edit_updates_own_latest_reply_keeps_history_and_blocks_user_messages() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        w.member_mut(&star).unwrap().messages.push(Message {
            id: "u1".into(),
            role: "user".into(),
            text: "请帮我写总结".into(),
            status: "sent".into(),
            at: "100".into(),
            ..Default::default()
        });
        w.member_mut(&star).unwrap().messages.push(Message {
            id: "a1".into(),
            role: "assistant".into(),
            text: "第一版草稿".into(),
            status: "sent".into(),
            at: "101".into(),
            ..Default::default()
        });

        // Cannot edit user message
        let err = w
            .edit_message(&star, &json!({"message_id": "u1", "text": "篡改用户消息"}))
            .unwrap_err();
        assert!(err.contains("助手回复"), "{err}");

        // Edit own latest reply (no message_id needed)
        let res = w
            .edit_message(&star, &json!({"text": "第二版定稿", "reason": "修正措辞"}))
            .unwrap();
        assert_eq!(res["message_id"], "a1");
        assert_eq!(res["edited"], true);
        assert_eq!(res["revision_count"], 1);
        let msg = w.member(&star).unwrap().messages.iter().find(|m| m.id == "a1").unwrap();
        assert_eq!(msg.text, "第二版定稿");
        assert!(!msg.edited_at.is_empty());
        assert_eq!(msg.edit_history.len(), 1);
        assert_eq!(msg.edit_history[0].text, "第一版草稿");
        assert_eq!(msg.edit_history[0].reason, "修正措辞");
    }

    #[test]
    fn agent_update_profile_updates_identity_and_preserves_memory_and_history() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        w.member_mut(&star).unwrap().settings.name = "小星".into();
        w.member_mut(&star).unwrap().settings.kernel = "pi".into();
        w.member_mut(&star).unwrap().permission = Permission::Auto;

        let created = w.create(&star, &json!({"name": "Mushroom"})).unwrap();
        let mush = created["id"].as_str().unwrap().to_owned();
        w.member_mut(&mush).unwrap().memories.push(Memory {
            id: "mem-1".into(),
            text: "偏好简洁中文回复".into(),
            source: "user".into(),
        });
        w.member_mut(&mush).unwrap().messages.push(Message {
            id: "m1".into(),
            role: "assistant".into(),
            text: "历史消息保留".into(),
            status: "sent".into(),
            ..Default::default()
        });

        let updated = w
            .update_agent_profile(
                dir.path(),
                &star,
                &json!({
                    "agent_id": "Mushroom",
                    "name": "墨鱼",
                    "duty": "负责后端接口与数据库审查",
                    "bio": "专注高并发与数据一致性",
                    "preferences": "回复先给结论再给细节",
                }),
                None,
            )
            .unwrap();
        assert_eq!(updated["name"], "墨鱼");
        assert_eq!(updated["duty"], "负责后端接口与数据库审查");
        assert_eq!(updated["bio"], "专注高并发与数据一致性");
        // History and memory preserved
        assert_eq!(w.member(&mush).unwrap().memories.len(), 1);
        assert_eq!(w.member(&mush).unwrap().messages.len(), 1);
    }

    #[test]
    fn superior_agent_answers_child_question_but_sensitive_approval_requires_user() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        w.member_mut(&star).unwrap().settings.name = "小星".into();
        w.member_mut(&star).unwrap().settings.kernel = "pi".into();
        w.member_mut(&star).unwrap().permission = Permission::Full;

        let mush = w.create(&star, &json!({"name": "Mushroom"})).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        w.member_mut(&mush).unwrap().settings.kernel = "pi".into();
        let bystander = w.create(&star, &json!({"name": "旁观者"})).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        w.member_mut(&bystander).unwrap().settings.kernel = "pi".into();
        w.member_mut(&bystander).unwrap().permission = Permission::Full;

        let task_id = w
            .assign(
                &star,
                &json!({"target_id": mush, "title": "配置缓存", "goal": "选型并配置缓存"}),
                false,
                false,
                dir.path(),
            )
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();

        // Child asks a normal question with options
        let q = w
            .task_ask(
                &task_id,
                &json!({
                    "question": "缓存策略选哪个？",
                    "options": ["LRU", "LFU"],
                }),
            )
            .unwrap();
        let qid = q["approval_id"].as_str().unwrap().to_owned();

        // Unrelated bystander Agent cannot answer
        let err = w
            .answer_approval(&bystander, &json!({"id": qid, "answer": "LRU"}), false)
            .unwrap_err();
        assert!(err.contains("上级"), "{err}");

        // Superior Agent (star) can answer and wakes child task with the reply
        let (ctrl, ans) = w
            .answer_approval(&star, &json!({"id": qid, "answer": "LRU"}), false)
            .unwrap();
        assert!(ctrl.is_none());
        assert_eq!(ans["status"], "answered");
        assert_eq!(ans["matched_option"], true);
        assert!(w.member(&task_id).unwrap().queue.iter().any(|i| i.text.contains("LRU")));

        // Child asks a sensitive confirmation -> superior Agent MUST be rejected; only user can approve
        let sens = w
            .task_ask(
                &task_id,
                &json!({
                    "question": "确认删除生产环境旧表？",
                    "sensitive": true,
                }),
            )
            .unwrap();
        let sid = sens["approval_id"].as_str().unwrap().to_owned();
        let err = w
            .answer_approval(&star, &json!({"id": sid, "answer": "确认"}), false)
            .unwrap_err();
        assert!(err.contains("敏感操作"), "{err}");

        let (_ctrl, user_ans) = w
            .answer_approval(&star, &json!({"id": sid, "answer": "确认"}), true)
            .unwrap();
        assert_eq!(user_ans["answered_by"], "user");
    }

    #[test]
    fn child_and_sibling_tasks_cannot_self_answer_and_questions_survive_recovery() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        w.member_mut(&star).unwrap().settings.name = "小星".into();
        w.member_mut(&star).unwrap().settings.kernel = "pi".into();
        w.member_mut(&star).unwrap().permission = Permission::Full;

        let t1 = w
            .assign(&star, &json!({"title": "子任务1", "goal": "任务1"}), false, false, dir.path())
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let t2 = w
            .assign(&star, &json!({"title": "子任务2", "goal": "任务2"}), false, false, dir.path())
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();

        let q = w
            .task_ask(&t1, &json!({"question": "使用哪种格式？", "options": ["JSON", "YAML"]}))
            .unwrap();
        let qid = q["approval_id"].as_str().unwrap().to_owned();

        // Self-answering must be rejected
        assert!(w.answer_approval(&t1, &json!({"id": qid, "answer": "JSON"}), false).is_err());
        // Sibling background task under the same owner must also be rejected
        assert!(w.answer_approval(&t2, &json!({"id": qid, "answer": "JSON"}), false).is_err());

        // Pending task_question must survive restart recovery
        w.recover();
        assert_eq!(w.member(&t1).unwrap().approvals[0].status, "pending");

        // Main superior Agent can answer after recovery
        let (_, ans) = w
            .answer_approval(&star, &json!({"id": qid, "answer": "JSON"}), false)
            .unwrap();
        assert_eq!(ans["status"], "answered");
    }
}
