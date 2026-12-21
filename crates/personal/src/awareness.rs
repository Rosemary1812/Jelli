use super::*;
use std::collections::{HashMap, HashSet};
use std::path::Path;

pub fn member_status(member: &Member) -> &'static str {
    if member.approvals.iter().any(|p| p.status == "pending") {
        "waiting_approval"
    } else if member.status == "stopping" {
        "stopping"
    } else if member.in_flight {
        "running"
    } else if member.sending() {
        "starting"
    } else if member.queue.iter().any(|q| q.status == "queued") {
        "queued"
    } else if member.queue.iter().any(|q| q.status == "paused") {
        "waiting_input"
    } else if member.status == "error" || !member.error.is_empty() {
        "failed"
    } else {
        "idle"
    }
}

pub fn task_status(workspace: &Workspace, task: &Task) -> &'static str {
    let executor = workspace.members.get(workspace.executor(task));
    if executor.is_some_and(|m| m.approvals.iter().any(|p| p.task_id == task.id && p.status == "pending")) {
        return "waiting_approval";
    }
    if let Some(m) = executor
        && m.sending()
        && m.queue.iter().any(|q| q.id == task.turn)
    {
        if m.status == "stopping" {
            return "stopping";
        }
        return if m.in_flight { "running" } else { "starting" };
    }
    match task.status.as_str() {
        "queued" => "queued",
        "starting" => "starting",
        "running" => "running",
        "waiting" => "waiting_input",
        "approval" => "waiting_approval",
        "stopping" => "stopping",
        "cancelled" | "unknown" => "interrupted",
        "completed" | "review" => "completed",
        "failed" => "failed",
        _ => "idle",
    }
}

fn activity_visibility(status: &str, activity: &str) -> &'static str {
    if !matches!(status, "running" | "starting" | "waiting_approval" | "stopping") {
        "idle"
    } else if activity.is_empty() || matches!(activity, "正在回复" | "正在连接内核") {
        "turn_level"
    } else {
        "tool_level"
    }
}

fn message_attachments(msg: &Message) -> Vec<Value> {
    let mut out = Vec::new();
    for group in &msg.content {
        if group.kind != "files" {
            continue;
        }
        let Ok(data) = serde_json::from_str::<Value>(&group.data) else {
            continue;
        };
        let Some(files) = data["files"].as_array() else {
            continue;
        };
        for file in files {
            out.push(json!({
                "id": file["id"],
                "name": file["name"],
                "kind": file["kind"],
                "size": file["size"],
            }));
        }
    }
    out
}

fn reply_state(msg: &Message) -> &'static str {
    match msg.status.as_str() {
        "sent" => "completed",
        "streaming" | "sending" | "queued" => "streaming",
        "failed" => "failed",
        "interrupted" | "cancelled" | "outdated" => "interrupted",
        _ => "completed",
    }
}

fn format_message(seq: usize, msg: &Message, owner_agent_id: &str) -> Value {
    let sender = match msg.role.as_str() {
        "user" => "user",
        "assistant" => owner_agent_id,
        "agent" if !msg.related_agent_id.is_empty() => msg.related_agent_id.as_str(),
        other => other,
    };
    let attachments = message_attachments(msg);
    json!({
        "seq": seq,
        "id": msg.id,
        "role": msg.role,
        "sender": sender,
        "text": msg.text,
        "at": msg.at,
        "status": msg.status,
        "status_detail": msg.status_detail,
        "reply_to": msg.reply_to,
        "related_agent_id": msg.related_agent_id,
        "related_task_id": msg.related_task_id,
        "edited": !msg.edited_at.is_empty(),
        "edited_at": msg.edited_at,
        "edit_history_count": msg.edit_history.len(),
        "attachments": attachments,
    })
}

fn format_approval(
    workspace: &Workspace,
    member: &Member,
    approval: &Approval,
) -> Value {
    let agent_id = member.identity();
    let agent_name = workspace
        .members
        .get(agent_id)
        .map(|m| m.settings.name.as_str())
        .unwrap_or_default();
    let blocked_title = workspace
        .tasks
        .iter()
        .find(|t| t.id == approval.task_id)
        .map(|t| t.title.as_str())
        .unwrap_or("");
    let opts = if approval.options.is_empty() {
        vec!["accept".to_owned(), "decline".to_owned()]
    } else {
        approval.options.clone()
    };
    json!({
        "id": approval.id,
        "agent_id": agent_id,
        "agent_name": agent_name,
        "session_id": member.session,
        "task_id": approval.task_id,
        "blocked_title": blocked_title,
        "method": approval.method,
        "category": approval.category,
        "detail": approval.detail,
        "options": opts,
        "status": approval.status,
        "answer": approval.answer,
        "answered_by": approval.answered_by,
    })
}

fn status_priority(status: &str) -> u8 {
    match status {
        "waiting_approval" => 8,
        "stopping" => 7,
        "running" => 6,
        "starting" => 5,
        "waiting_input" => 4,
        "queued" => 3,
        "failed" => 2,
        "interrupted" => 1,
        _ => 0,
    }
}

fn matches_status_filter(status: &str, filter: &str) -> bool {
    if filter.is_empty() || filter == "all" {
        return true;
    }
    if filter == "active" {
        return matches!(
            status,
            "queued" | "starting" | "running" | "waiting_input" | "waiting_approval" | "stopping"
        );
    }
    status == filter
}

impl Workspace {
    pub fn agent_list_awareness(&self, root: &Path) -> Vec<Value> {
        let mut out = Vec::new();
        for member in self.members.values().filter(|m| m.owner_id.is_empty()) {
            let (duty, bio) = documents::profile_summary(root, member);
            let main_status = member_status(member);
            let mut overall = main_status;
            let mut running_bg = 0u32;
            let mut queued_bg = 0u32;
            let mut approval_pending = member
                .approvals
                .iter()
                .filter(|p| p.status == "pending")
                .count() as u32;
            let mut latest_active = member.effective_last_active_at();
            let mut active_activity = member.activity.clone();

            for bg in self.members.values().filter(|m| m.owner_id == member.id) {
                let s = member_status(bg);
                if status_priority(s) > status_priority(overall) {
                    overall = s;
                    if !bg.activity.is_empty() {
                        active_activity = bg.activity.clone();
                    }
                }
                match s {
                    "running" | "starting" | "stopping" => running_bg += 1,
                    "queued" => queued_bg += 1,
                    _ => {}
                }
                approval_pending += bg.approvals.iter().filter(|p| p.status == "pending").count() as u32;
                let bg_active = bg.effective_last_active_at();
                if bg_active > latest_active {
                    latest_active = bg_active;
                }
            }

            let visibility = activity_visibility(overall, &active_activity);
            out.push(json!({
                "id": member.id,
                "is_main": member.id == self.main,
                "name": member.settings.name,
                "duty": duty,
                "bio": bio,
                "kernel": member.settings.kernel,
                "setup": member.setup(),
                "status": overall,
                "main_status": main_status,
                "activity": active_activity,
                "activity_visibility": visibility,
                "last_active_at": latest_active,
                "sessions": {
                    "main_session_id": member.session,
                    "running_background": running_bg,
                    "queued_background": queued_bg,
                    "approval_pending": approval_pending,
                }
            }));
        }
        out
    }

    pub fn resolve_agent_filter(&self, raw: &str) -> Option<String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        if let Some(m) = self.members.get(trimmed).filter(|m| m.owner_id.is_empty()) {
            return Some(m.id.clone());
        }
        self.members
            .values()
            .find(|m| m.owner_id.is_empty() && m.settings.name.eq_ignore_ascii_case(trimmed))
            .map(|m| m.id.clone())
    }

    fn task_subtree(&self, root_task_id: &str) -> HashSet<String> {
        let mut set = HashSet::new();
        if !self.tasks.iter().any(|t| t.id == root_task_id) {
            return set;
        }
        set.insert(root_task_id.to_owned());
        loop {
            let before = set.len();
            for t in &self.tasks {
                if !t.parent_id.is_empty() && set.contains(&t.parent_id) {
                    set.insert(t.id.clone());
                }
            }
            if set.len() == before {
                break;
            }
        }
        set
    }

    pub fn session_list(&self, args: &Value) -> Result<Value, String> {
        let agent_filter_raw = text(args, "agent_id");
        let agent_filter = if agent_filter_raw.is_empty() {
            None
        } else {
            Some(
                self.resolve_agent_filter(&agent_filter_raw)
                    .ok_or_else(|| format!("未找到 Agent：{agent_filter_raw}"))?,
            )
        };
        let workspace_filter = text(args, "workspace");
        let project_filter = text(args, "project");
        let dir_filter = if !workspace_filter.is_empty() {
            workspace_filter
        } else {
            project_filter
        };
        let status_filter = text(args, "status");
        let kind_filter = text(args, "kind");
        let root_task_id = text(args, "root_task_id");
        let include_approvals = args.get("include_approvals").and_then(Value::as_bool).unwrap_or(true);

        let subtree = if root_task_id.is_empty() {
            None
        } else {
            let set = self.task_subtree(&root_task_id);
            if set.is_empty() {
                return Err(format!("未找到任务：{root_task_id}"));
            }
            Some(set)
        };

        let mut children_by_task: HashMap<&str, Vec<String>> = HashMap::new();
        for t in &self.tasks {
            if !t.parent_id.is_empty() {
                children_by_task.entry(&t.parent_id).or_default().push(t.id.clone());
            }
        }

        let mut sessions = Vec::new();
        let mut all_pending_approvals = Vec::new();

        // Main sessions
        if subtree.is_none() && (kind_filter.is_empty() || kind_filter == "all" || kind_filter == "main") {
            for member in self.members.values().filter(|m| m.owner_id.is_empty()) {
                if let Some(ref aid) = agent_filter
                    && &member.id != aid
                {
                    continue;
                }
                if !dir_filter.is_empty()
                    && !member
                        .settings
                        .workspace
                        .to_lowercase()
                        .contains(&dir_filter.to_lowercase())
                {
                    continue;
                }
                let st = member_status(member);
                if !matches_status_filter(st, &status_filter) {
                    continue;
                }
                let pending: Vec<Value> = member
                    .approvals
                    .iter()
                    .filter(|p| p.status == "pending")
                    .map(|p| format_approval(self, member, p))
                    .collect();
                if include_approvals {
                    all_pending_approvals.extend(pending.iter().cloned());
                }
                let bg_children: Vec<String> = self
                    .tasks
                    .iter()
                    .filter(|t| t.parent_id.is_empty() && t.requester_id == member.id)
                    .map(|t| t.id.clone())
                    .collect();
                sessions.push(json!({
                    "session_id": member.session,
                    "kind": "main",
                    "agent_id": member.id,
                    "agent_name": member.settings.name,
                    "kernel": member.settings.kernel,
                    "setup": member.setup(),
                    "status": st,
                    "activity": member.activity,
                    "activity_visibility": activity_visibility(st, &member.activity),
                    "last_active_at": member.effective_last_active_at(),
                    "workspace": member.settings.workspace,
                    "task_id": "",
                    "title": "",
                    "goal": "",
                    "parent_task_id": "",
                    "requester_id": "",
                    "assignee_id": member.id,
                    "children": bg_children,
                    "error": member.error,
                    "message_count": member.messages.len(),
                    "pending_approvals": pending,
                }));
            }
        }

        // Background / delegated task sessions
        if kind_filter.is_empty() || kind_filter == "all" || kind_filter == "background" {
            for task in &self.tasks {
                if let Some(ref set) = subtree
                    && !set.contains(&task.id)
                {
                    continue;
                }
                if let Some(ref aid) = agent_filter
                    && &task.assignee_id != aid
                    && &task.requester_id != aid
                {
                    continue;
                }
                let exec_id = self.executor(task);
                let exec_member = self.members.get(exec_id);
                let cwd = if !task.cwd.is_empty() {
                    task.cwd.as_str()
                } else {
                    exec_member.map(|m| m.settings.workspace.as_str()).unwrap_or("")
                };
                if !dir_filter.is_empty() && !cwd.to_lowercase().contains(&dir_filter.to_lowercase()) {
                    continue;
                }
                let st = task_status(self, task);
                if !matches_status_filter(st, &status_filter) {
                    continue;
                }
                let assignee_name = self
                    .members
                    .get(&task.assignee_id)
                    .map(|m| m.settings.name.as_str())
                    .unwrap_or_default();
                let kernel = exec_member.map(|m| m.settings.kernel.as_str()).unwrap_or_default();
                let raw_activity = exec_member.map(|m| m.activity.as_str()).unwrap_or_default();
                let activity = if task.status == "waiting" && raw_activity.is_empty() {
                    "正在等待其他 Agent 的结果"
                } else {
                    raw_activity
                };
                let pending: Vec<Value> = exec_member
                    .map(|m| {
                        m.approvals
                            .iter()
                            .filter(|p| p.status == "pending" && p.task_id == task.id)
                            .map(|p| format_approval(self, m, p))
                            .collect()
                    })
                    .unwrap_or_default();
                if include_approvals {
                    for item in &pending {
                        if !all_pending_approvals.iter().any(|a| a["id"] == item["id"]) {
                            all_pending_approvals.push(item.clone());
                        }
                    }
                }
                let isolated = self.members.contains_key(&task.id);
                let msg_count = exec_member
                    .map(|m| {
                        if isolated {
                            m.messages.len()
                        } else {
                            m.messages.iter().filter(|msg| msg.related_task_id == task.id).count()
                        }
                    })
                    .unwrap_or(0);
                let last_active = exec_member
                    .map(|m| {
                        if isolated {
                            m.effective_last_active_at()
                        } else {
                            m.messages
                                .iter()
                                .rev()
                                .find(|msg| msg.related_task_id == task.id && !msg.at.is_empty())
                                .map(|msg| msg.at.clone())
                                .unwrap_or_default()
                        }
                    })
                    .unwrap_or_default();
                let session_id = exec_member
                    .map(|m| self.conversation_id(m, Some(task)))
                    .unwrap_or(task.id.as_str());
                let result_preview: String = task.result.chars().take(240).collect();
                sessions.push(json!({
                    "session_id": session_id,
                    "kind": "background",
                    "isolated": isolated,
                    "agent_id": task.assignee_id,
                    "agent_name": assignee_name,
                    "kernel": kernel,
                    "status": st,
                    "raw_status": task.status,
                    "review_pending": task.status == "review",
                    "activity": activity,
                    "activity_visibility": activity_visibility(st, activity),
                    "last_active_at": last_active,
                    "workspace": cwd,
                    "task_id": task.id,
                    "title": task.title,
                    "goal": task.goal,
                    "parent_task_id": task.parent_id,
                    "requester_id": task.requester_id,
                    "assignee_id": task.assignee_id,
                    "children": children_by_task.get(task.id.as_str()).cloned().unwrap_or_default(),
                    "result_summary": result_preview,
                    "error": task.error,
                    "message_count": msg_count,
                    "pending_approvals": pending,
                }));
            }
        }

        Ok(json!({
            "sessions": sessions,
            "pending_approvals": all_pending_approvals,
        }))
    }

    pub fn conversation_id<'a>(&self, member: &'a Member, task: Option<&'a Task>) -> &'a str {
        match task {
            Some(t) if !self.members.contains_key(&t.id) => &t.id,
            Some(t) if !t.session.is_empty() => &t.session,
            _ => &member.session,
        }
    }

    pub fn session_read(&self, args: &Value) -> Result<Value, String> {
        let session_id_arg = text(args, "session_id");
        let agent_id_arg = text(args, "agent_id");
        let task_id_arg = text(args, "task_id");

        // Resolve target: task_id -> session_id (matches task.id, background member.session, main member.session, or agent_id) -> agent_id
        let (target_member, target_task): (&Member, Option<&Task>) = if !task_id_arg.is_empty() {
            let t = self
                .tasks
                .iter()
                .find(|t| t.id == task_id_arg)
                .ok_or_else(|| format!("未找到任务：{task_id_arg}"))?;
            let m = self.member(self.executor(t))?;
            (m, Some(t))
        } else if !session_id_arg.is_empty() {
            if let Some(t) = self.tasks.iter().find(|t| t.id == session_id_arg) {
                (self.member(self.executor(t))?, Some(t))
            } else if let Some(m) = self.members.values().find(|m| m.id != channel::COORDINATOR && m.session == session_id_arg) {
                let t = if !m.owner_id.is_empty() {
                    self.tasks.iter().find(|t| t.id == m.id)
                } else {
                    None
                };
                (m, t)
            } else if let Some(aid) = self.resolve_agent_filter(&session_id_arg) {
                (self.member(&aid)?, None)
            } else {
                return Err(format!("未找到会话：{session_id_arg}"));
            }
        } else if !agent_id_arg.is_empty() {
            let aid = self
                .resolve_agent_filter(&agent_id_arg)
                .ok_or_else(|| format!("未找到 Agent：{agent_id_arg}"))?;
            (self.member(&aid)?, None)
        } else {
            return Err("请提供 session_id、agent_id 或 task_id".into());
        };

        let isolated_task = target_task.is_some_and(|t| self.members.contains_key(&t.id));
        let owner_agent_id = target_member.identity();
        let owner_name = self
            .members
            .get(owner_agent_id)
            .map(|m| m.settings.name.as_str())
            .unwrap_or_default();

        // Collect visible messages for this session (never mutates target_member or last_active_at)
        let direct_children: HashSet<&str> = target_task
            .map(|t| {
                self.tasks
                    .iter()
                    .filter(|c| c.parent_id == t.id)
                    .map(|c| c.id.as_str())
                    .collect()
            })
            .unwrap_or_default();
        let all_msgs: Vec<(usize, &Message)> = target_member
            .messages
            .iter()
            .enumerate()
            .filter(|(_, m)| match target_task {
                Some(t) if !isolated_task => {
                    m.related_task_id == t.id
                        || (m.role == "agent" && direct_children.contains(m.related_task_id.as_str()))
                }
                _ => true,
            })
            .collect();

        let st = match target_task {
            Some(t) => task_status(self, t),
            None => member_status(target_member),
        };

        // Last completed valid assistant reply & latest reply state (Req 05)
        let last_completed = all_msgs
            .iter()
            .rev()
            .find(|(_, m)| m.role == "assistant" && m.status == "sent" && !m.text.trim().is_empty())
            .map(|(_, m)| {
                json!({
                    "id": m.id,
                    "text": m.text,
                    "at": m.at,
                    "status": "completed",
                })
            });
        let latest_assistant = all_msgs.iter().rev().find(|(_, m)| m.role == "assistant");
        let latest_reply_state = match st {
            "running" | "starting" | "stopping" => "streaming",
            "failed" => "failed",
            "interrupted" => "interrupted",
            _ => latest_assistant
                .map(|(_, m)| reply_state(m))
                .unwrap_or("none"),
        };
        let latest_reply = latest_assistant.map(|(_, m)| {
            json!({
                "id": m.id,
                "text": m.text,
                "at": m.at,
                "status": reply_state(m),
                "raw_status": m.status,
                "status_detail": m.status_detail,
            })
        });

        let only_last_reply = args
            .get("only_last_reply")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let raw_activity = target_member.activity.as_str();
        let activity = if target_task.is_some_and(|t| t.status == "waiting") && raw_activity.is_empty() {
            "正在等待其他 Agent 的结果"
        } else {
            raw_activity
        };

        let task_meta = target_task.map(|t| {
            let children: Vec<String> = self
                .tasks
                .iter()
                .filter(|c| c.parent_id == t.id)
                .map(|c| c.id.clone())
                .collect();
            json!({
                "id": t.id,
                "title": t.title,
                "goal": t.goal,
                "status": st,
                "raw_status": t.status,
                "parent_task_id": t.parent_id,
                "requester_id": t.requester_id,
                "assignee_id": t.assignee_id,
                "children": children,
                "result": t.result,
                "review": t.review,
                "error": t.error,
            })
        });

        if only_last_reply {
            return Ok(json!({
                "session_id": self.conversation_id(target_member, target_task),
                "kind": if target_task.is_some() { "background" } else { "main" },
                "agent_id": owner_agent_id,
                "agent_name": owner_name,
                "status": st,
                "activity": activity,
                "activity_visibility": activity_visibility(st, activity),
                "last_active_at": target_member.effective_last_active_at(),
                "task": task_meta,
                "last_completed_reply": last_completed,
                "latest_reply_state": latest_reply_state,
                "latest_reply": latest_reply,
            }));
        }

        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(20)
            .clamp(1, 100) as usize;
        let before = text(args, "before");
        let after = text(args, "after");
        let around = text(args, "around");
        let query = text(args, "query").trim().to_lowercase();

        let matches_query = |m: &Message| -> bool {
            query.is_empty() || m.text.to_lowercase().contains(&query)
        };

        let (slice, has_more_before, has_more_after): (Vec<(usize, &Message)>, bool, bool) =
            if !around.is_empty() {
                let pos = all_msgs
                    .iter()
                    .position(|(_, m)| m.id == around)
                    .ok_or_else(|| format!("未找到消息：{around}"))?;
                if query.is_empty() {
                    let half = limit / 2;
                    let start = pos.saturating_sub(half);
                    let end = (start + limit).min(all_msgs.len());
                    let start = end.saturating_sub(limit);
                    (all_msgs[start..end].to_vec(), start > 0, end < all_msgs.len())
                } else {
                    let matched: Vec<_> = all_msgs
                        .iter()
                        .enumerate()
                        .filter(|(_, (_, m))| matches_query(m))
                        .collect();
                    let center = matched.partition_point(|(idx, _)| *idx < pos).min(matched.len());
                    let half = limit / 2;
                    let start = center.saturating_sub(half);
                    let end = (start + limit).min(matched.len());
                    let start = end.saturating_sub(limit);
                    let items = matched[start..end].iter().map(|(_, item)| **item).collect();
                    (items, start > 0, end < matched.len())
                }
            } else if !before.is_empty() {
                let pos = all_msgs
                    .iter()
                    .position(|(_, m)| m.id == before)
                    .ok_or_else(|| format!("未找到游标消息：{before}"))?;
                let matched_before: Vec<_> = all_msgs[..pos]
                    .iter()
                    .copied()
                    .filter(|(_, m)| matches_query(m))
                    .collect();
                let start = matched_before.len().saturating_sub(limit);
                let more_after = all_msgs[pos..].iter().any(|(_, m)| matches_query(m));
                (matched_before[start..].to_vec(), start > 0, more_after)
            } else if !after.is_empty() {
                let pos = all_msgs
                    .iter()
                    .position(|(_, m)| m.id == after)
                    .ok_or_else(|| format!("未找到游标消息：{after}"))?;
                let matched_after: Vec<_> = all_msgs[(pos + 1).min(all_msgs.len())..]
                    .iter()
                    .copied()
                    .filter(|(_, m)| matches_query(m))
                    .collect();
                let end = limit.min(matched_after.len());
                let more_before = all_msgs[..=pos].iter().any(|(_, m)| matches_query(m));
                (matched_after[..end].to_vec(), more_before, end < matched_after.len())
            } else {
                let matched: Vec<_> = all_msgs
                    .iter()
                    .copied()
                    .filter(|(_, m)| matches_query(m))
                    .collect();
                let start = matched.len().saturating_sub(limit);
                (matched[start..].to_vec(), start > 0, false)
            };

        let oldest_id = slice.first().map(|(_, m)| m.id.clone()).unwrap_or_default();
        let newest_id = slice.last().map(|(_, m)| m.id.clone()).unwrap_or_default();
        let messages: Vec<Value> = slice
            .iter()
            .map(|(seq, m)| format_message(*seq, m, owner_agent_id))
            .collect();

        Ok(json!({
            "session_id": self.conversation_id(target_member, target_task),
            "kind": if target_task.is_some() { "background" } else { "main" },
            "agent_id": owner_agent_id,
            "agent_name": owner_name,
            "status": st,
            "activity": activity,
            "activity_visibility": activity_visibility(st, activity),
            "last_active_at": target_member.effective_last_active_at(),
            "task": task_meta,
            "last_completed_reply": last_completed,
            "latest_reply_state": latest_reply_state,
            "latest_reply": latest_reply,
            "messages": messages,
            "pagination": {
                "total_messages": all_msgs.len(),
                "returned": messages.len(),
                "has_more_before": has_more_before,
                "has_more_after": has_more_after,
                "oldest_id": oldest_id,
                "newest_id": newest_id,
            }
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_workspace() -> (tempfile::TempDir, Workspace, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let main = w.main.clone();
        {
            let m = w.member_mut(&main).unwrap();
            m.settings.name = "小星".into();
            m.settings.kernel = "pi".into();
            m.settings.workspace = "/proj/tidepool".into();
        }
        let mushroom = text(
            &w.create(&main, &json!({"name": "Mushroom", "kernel": "codex"}))
                .unwrap(),
            "id",
        );
        w.member_mut(&mushroom).unwrap().settings.workspace = "/proj/tidepool".into();
        (dir, w, main, mushroom)
    }

    #[test]
    fn agent_list_includes_profile_status_and_unstarted_without_chat_leak() {
        let (dir, mut w, _main, mushroom) = setup_workspace();
        let unstarted = Member::new(Settings {
            name: "未启动助手".into(),
            kernel: String::new(),
            ..Default::default()
        });
        let unstarted_id = unstarted.id.clone();
        w.insert_agent(unstarted).unwrap();

        // Write PROFILE.md for Mushroom
        let profile_dir = dir.path().join("agents").join(&mushroom);
        fs::create_dir_all(&profile_dir).unwrap();
        fs::write(
            profile_dir.join("PROFILE.md"),
            "# Agent 身份\n\n<!-- tidepool-name:start -->\nMushroom\n<!-- tidepool-name:end -->\n\n## 职责\n负责后端认证与数据库开发\n\n## 简介\n熟悉 Rust 与 SQLite 的主力开发助手\n",
        )
        .unwrap();

        // Add private chat message to Mushroom to ensure agent_list does NOT leak chat text
        let m = w.member_mut(&mushroom).unwrap();
        m.in_flight = true;
        m.activity = "正在修改代码（auth.rs）".into();
        m.last_active_at = "1700000100".into();
        m.messages.push(Message {
            id: "secret-msg".into(),
            role: "user".into(),
            text: "SECRET_PRIVATE_CHAT".into(),
            status: "sent".into(),
            at: "1700000090".into(),
            ..Default::default()
        });

        let list = w.agent_list_awareness(dir.path());
        assert_eq!(list.len(), 3);
        let serialized = json!(list).to_string();
        assert!(!serialized.contains("SECRET_PRIVATE_CHAT"));

        let mush = list.iter().find(|a| a["id"] == mushroom).unwrap();
        assert_eq!(mush["duty"], "负责后端认证与数据库开发");
        assert_eq!(mush["bio"], "熟悉 Rust 与 SQLite 的主力开发助手");
        assert_eq!(mush["status"], "running");
        assert_eq!(mush["activity"], "正在修改代码（auth.rs）");
        assert_eq!(mush["activity_visibility"], "tool_level");
        assert_eq!(mush["last_active_at"], "1700000100");

        let idle_unstarted = list.iter().find(|a| a["id"] == unstarted_id).unwrap();
        assert_eq!(idle_unstarted["name"], "未启动助手");
        assert_eq!(idle_unstarted["setup"], "migration");
        assert_eq!(idle_unstarted["status"], "idle");
    }

    #[test]
    fn session_list_filters_by_agent_status_project_subtree_and_collects_approvals() {
        let (dir, mut w, main, mushroom) = setup_workspace();
        let backend_dir = dir.path().join("backend");
        fs::create_dir_all(&backend_dir).unwrap();
        w.member_mut(&mushroom).unwrap().settings.workspace =
            backend_dir.to_string_lossy().into_owned();
        let parent = text(
            &w.assign(
                &main,
                &json!({"title": "登录功能", "goal": "开发登录", "target_id": mushroom}),
                false,
                false,
                dir.path(),
            )
            .unwrap(),
            "id",
        );
        // Simulate running parent & spawning a child task (parent runs in its own isolated session)
        w.member_mut(&parent).unwrap().queue[0].status = "sending".into();
        let turn_id = w.member(&parent).unwrap().queue[0].id.clone();
        w.tasks[0].turn = turn_id;
        w.tasks[0].status = "running".into();
        let child = text(
            &w.assign(
                &parent,
                &json!({"title": "接口测试", "goal": "测试认证"}),
                false,
                false,
                dir.path(),
            )
            .unwrap(),
            "id",
        );
        w.member_mut(&child).unwrap().approvals.push(Approval {
            id: "appr-1".into(),
            task_id: child.clone(),
            method: "confirm".into(),
            detail: "允许运行测试脚本？".into(),
            status: "pending".into(),
            ..Default::default()
        });

        let all = w.session_list(&json!({})).unwrap();
        assert_eq!(all["pending_approvals"].as_array().unwrap().len(), 1);
        assert_eq!(all["pending_approvals"][0]["id"], "appr-1");

        let by_status = w
            .session_list(&json!({"status": "waiting_approval"}))
            .unwrap();
        let waiting = by_status["sessions"].as_array().unwrap();
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0]["task_id"], child);

        let subtree = w.session_list(&json!({"root_task_id": parent})).unwrap();
        let tree_ids: Vec<_> = subtree["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["task_id"].as_str().unwrap())
            .collect();
        assert_eq!(tree_ids, vec![parent.as_str(), child.as_str()]);
        assert_eq!(subtree["sessions"][0]["children"], json!([child]));

        let by_project = w
            .session_list(&json!({"project": "backend", "kind": "main"}))
            .unwrap();
        assert_eq!(by_project["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(by_project["sessions"][0]["agent_id"], mushroom);
    }

    #[test]
    fn session_read_paginates_stably_when_new_messages_arrive_and_preserves_last_active() {
        let (_dir, mut w, _main, mushroom) = setup_workspace();
        let m = w.member_mut(&mushroom).unwrap();
        m.last_active_at = "1700000050".into();
        for i in 1..=6 {
            m.messages.push(Message {
                id: format!("m{i}"),
                role: if i % 2 == 1 { "user" } else { "assistant" }.into(),
                text: format!("第 {i} 条消息：{}", if i == 2 { "设计方案 A" } else { "普通内容" }),
                status: "sent".into(),
                at: format!("{}", 1700000000 + i),
                ..Default::default()
            });
        }
        // Add an interrupted newer assistant reply
        m.messages.push(Message {
            id: "m7".into(),
            role: "assistant".into(),
            text: "半截回复".into(),
            status: "interrupted".into(),
            status_detail: "用户停止".into(),
            at: "1700000007".into(),
            ..Default::default()
        });

        // Page 1: latest 3
        let p1 = w
            .session_read(&json!({"agent_id": "Mushroom", "limit": 3}))
            .unwrap();
        let ids1: Vec<_> = p1["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids1, vec!["m5", "m6", "m7"]);
        assert_eq!(p1["last_completed_reply"]["id"], "m6");
        assert_eq!(p1["latest_reply_state"], "interrupted");
        assert_eq!(p1["pagination"]["has_more_before"], true);

        // Append new messages while paging backwards
        w.member_mut(&mushroom).unwrap().messages.push(Message {
            id: "m8".into(),
            role: "user".into(),
            text: "新消息".into(),
            status: "sent".into(),
            at: "1700000008".into(),
            ..Default::default()
        });

        // Page 2 using stable `before` cursor: no duplicates or skipped messages
        let p2 = w
            .session_read(&json!({"agent_id": mushroom, "before": "m5", "limit": 3}))
            .unwrap();
        let ids2: Vec<_> = p2["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids2, vec!["m2", "m3", "m4"]);

        // Query + around
        let q = w
            .session_read(&json!({"agent_id": mushroom, "query": "设计方案"}))
            .unwrap();
        assert_eq!(q["messages"].as_array().unwrap().len(), 1);
        assert_eq!(q["messages"][0]["id"], "m2");

        let around = w
            .session_read(&json!({"agent_id": mushroom, "around": "m2", "limit": 3}))
            .unwrap();
        let ids_around: Vec<_> = around["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids_around, vec!["m1", "m2", "m3"]);

        // Reading never mutates last_active_at
        assert_eq!(w.member(&mushroom).unwrap().last_active_at, "1700000050");
    }

    #[test]
    fn review_fixes_cover_delegated_sessions_child_reports_live_reply_state_search_pagination_and_profile_precedence() {
        let (dir, mut w, main, mushroom) = setup_workspace();
        let backend_dir = dir.path().join("backend");
        fs::create_dir_all(&backend_dir).unwrap();
        w.member_mut(&mushroom).unwrap().settings.workspace =
            backend_dir.to_string_lossy().into_owned();
        // BUG_0005: archived settings.duty should be overridden by PROFILE.md
        w.member_mut(&mushroom).unwrap().settings.duty = "旧的已退休职责".into();
        let profile_dir = dir.path().join("agents").join(&mushroom);
        fs::create_dir_all(&profile_dir).unwrap();
        fs::write(profile_dir.join("PROFILE.md"), "## 职责\n新的认证开发职责\n").unwrap();
        let list = w.agent_list_awareness(dir.path());
        let mush_item = list.iter().find(|a| a["id"] == mushroom).unwrap();
        assert_eq!(mush_item["duty"], "新的认证开发职责");

        // Seed unrelated main chat on Mushroom
        w.member_mut(&mushroom).unwrap().messages.push(Message {
            id: "main-only".into(),
            role: "user".into(),
            text: "MAIN_CHAT_UNRELATED".into(),
            status: "sent".into(),
            at: "1700000001".into(),
            ..Default::default()
        });

        // Create cross-Agent delegated parent task (non-isolated) + child task
        let parent = text(
            &w.assign(
                &main,
                &json!({"title": "父任务", "goal": "执行父任务", "target_id": mushroom}),
                false,
                false,
                dir.path(),
            )
            .unwrap(),
            "id",
        );
        w.member_mut(&parent).unwrap().queue[0].status = "sending".into();
        let turn_id = w.member(&parent).unwrap().queue[0].id.clone();
        w.tasks[0].turn = turn_id;
        w.tasks[0].status = "running".into();
        let child = text(
            &w.assign(
                &parent,
                &json!({"title": "子任务", "goal": "跑单测"}),
                false,
                false,
                dir.path(),
            )
            .unwrap(),
            "id",
        );
        // Simulate child report tagged with child.id on parent's isolated member
        w.member_mut(&parent).unwrap().messages.push(Message {
            id: "child-rep".into(),
            role: "agent".into(),
            text: "CHILD_REPORT_OK".into(),
            related_task_id: child.clone(),
            status: "sent".into(),
            at: "1700000010".into(),
            ..Default::default()
        });

        // Cross-Agent delegated tasks now run in their own isolated background session
        let listed = w.session_list(&json!({"kind": "background"})).unwrap();
        let parent_entry = listed["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["task_id"] == parent)
            .unwrap();
        assert_eq!(parent_entry["session_id"], w.member(&parent).unwrap().session);

        // Passing that session_id to session_read opens the parent task (excluding main-only) AND includes child report (BUG_0003)
        let read_parent = w
            .session_read(&json!({"session_id": parent_entry["session_id"]}))
            .unwrap();
        for compact in [false, true] {
            let page = w.session_read(&json!({"task_id": parent, "only_last_reply": compact})).unwrap();
            assert_eq!(page["session_id"], parent_entry["session_id"]);
            let next = w.session_read(&json!({"session_id": page["session_id"]})).unwrap();
            assert_eq!(next["kind"], "background");
            assert_eq!(next["messages"], read_parent["messages"]);
        }
        let texts: Vec<_> = read_parent["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["text"].as_str().unwrap())
            .collect();
        assert!(!texts.contains(&"MAIN_CHAT_UNRELATED"), "{texts:?}");
        assert!(texts.contains(&"CHILD_REPORT_OK"), "{texts:?}");

        // Workspaces saved before isolated execution still use a shared worker.
        let mut legacy = w.clone();
        let old = legacy.members.remove(&parent).unwrap();
        legacy.member_mut(&mushroom).unwrap().messages.extend(old.messages);
        for compact in [false, true] {
            let page = legacy.session_read(&json!({"task_id": parent, "only_last_reply": compact})).unwrap();
            assert_eq!(page["session_id"], parent);
            let next = legacy.session_read(&json!({"session_id": page["session_id"]})).unwrap();
            assert_eq!(next["kind"], "background");
            assert!(!next["messages"].to_string().contains("MAIN_CHAT_UNRELATED"));
            assert!(next["messages"].to_string().contains("CHILD_REPORT_OK"));
        }

        // BUG_0002: live streaming / failed turn updates latest_reply_state even without saved assistant text
        w.member_mut(&mushroom).unwrap().in_flight = true;
        let streaming = w
            .session_read(&json!({"agent_id": mushroom, "only_last_reply": true}))
            .unwrap();
        assert_eq!(streaming["latest_reply_state"], "streaming");

        w.member_mut(&mushroom).unwrap().in_flight = false;
        w.member_mut(&mushroom).unwrap().queue.clear();
        w.member_mut(&mushroom).unwrap().status = "error".into();
        w.member_mut(&mushroom).unwrap().error = "kernel crashed".into();
        let failed = w
            .session_read(&json!({"agent_id": mushroom, "only_last_reply": true}))
            .unwrap();
        assert_eq!(failed["latest_reply_state"], "failed");

        // BUG_0004: query + before cursor paginates matched messages without repeating
        for i in 1..=4 {
            w.member_mut(&mushroom).unwrap().messages.push(Message {
                id: format!("q{i}"),
                role: "user".into(),
                text: format!("MATCH_KEY #{i}"),
                status: "sent".into(),
                at: format!("{}", 1700000100 + i),
                ..Default::default()
            });
        }
        let qp1 = w
            .session_read(&json!({"agent_id": mushroom, "query": "MATCH_KEY", "limit": 2}))
            .unwrap();
        let qids1: Vec<_> = qp1["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap())
            .collect();
        assert_eq!(qids1, vec!["q3", "q4"]);
        assert_eq!(qp1["pagination"]["has_more_before"], true);

        let qp2 = w
            .session_read(&json!({
                "agent_id": mushroom,
                "query": "MATCH_KEY",
                "before": qp1["pagination"]["oldest_id"],
                "limit": 2
            }))
            .unwrap();
        let qids2: Vec<_> = qp2["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap())
            .collect();
        assert_eq!(qids2, vec!["q1", "q2"]);
        assert_eq!(qp2["pagination"]["has_more_before"], false);

        // Searching before a valid non-matching cursor message still finds matches
        w.member_mut(&mushroom).unwrap().messages.push(Message {
            id: "non-match".into(),
            role: "user".into(),
            text: "unrelated trailing note".into(),
            status: "sent".into(),
            at: "1700000199".into(),
            ..Default::default()
        });
        let qp_nonmatch = w
            .session_read(&json!({
                "agent_id": mushroom,
                "query": "MATCH_KEY",
                "before": "non-match",
                "limit": 2
            }))
            .unwrap();
        let qids_nm: Vec<_> = qp_nonmatch["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap())
            .collect();
        assert_eq!(qids_nm, vec!["q3", "q4"]);
    }
}
