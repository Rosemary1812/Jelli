use super::*;

impl App {
    pub(super) fn avatar_path(&self, id: &str) -> Option<PathBuf> {
        let dir = self.root.join("avatars");
        if Uuid::parse_str(id).ok()?.to_string() != id || dir.is_symlink() {
            return None;
        }
        Some(dir.join(format!("{id}.png")))
    }

    // Older clients omit avatarId. Only an explicit empty string restores the mascot.
    pub fn update_avatar(&self, member: &mut Member, args: &Value) -> Result<(), String> {
        let Some(value) = args.get("avatarId") else { return Ok(()) };
        let id = value.as_str().ok_or("无效的头像编号")?;
        if !id.is_empty() {
            let path = self.avatar_path(id).ok_or("无效的头像编号")?;
            // Keep the editor's staging link alive for retries until it closes.
            if !path.exists() {
                let dir = self.root.join("avatars/pending");
                let crop = dir.join(format!("{id}.png"));
                if dir.is_symlink() || crop.is_symlink() || !crop.is_file() {
                    return Err("头像文件不可用，请重新选择图片".into());
                }
                fs::hard_link(crop, &path).map_err(|e| e.to_string())?;
            }
            if path.is_symlink() || !path.is_file() {
                return Err("头像文件不可用，请重新选择图片".into());
            }
        }
        id.clone_into(&mut member.avatar_id);
        Ok(())
    }

    // The caller holds the database lock so another member cannot claim the file mid-cleanup.
    fn remove_unused_avatar(&self, state: &Workspace, id: &str) {
        if let Some(path) = self.avatar_path(id) {
            if !state.members.values().any(|m| m.avatar_id == id) {
                let _ = fs::remove_file(path);
            }
        }
    }

    pub(super) fn cleanup_replaced_avatars(&self, before: &Workspace, after: &Workspace) {
        for (key, member) in &before.members {
            let id = &member.avatar_id;
            if !id.is_empty() && after.members.get(key).is_none_or(|m| m.avatar_id != *id) {
                self.remove_unused_avatar(after, id);
            }
        }
    }

    pub fn mutate<T: Serialize + serde::de::DeserializeOwned>(
        &self,
        method: &str,
        args: &Value,
        aid: &str,
        engine: Option<&str>,
        f: impl FnOnce(&mut Workspace) -> Result<T, String>,
    ) -> Result<T, String> {
        // Check and commit under the same lock. Concurrent retries read
        // the committed result without changing sequence or notifying the UI.
        let mut db = self.db.lock().unwrap();
        let result = (|| {
            if let Some(session) = args.get("session_id") {
                let a = db.state.member(aid)?;
                if *session != a.session || !a.owner_id.is_empty() {
                    return Err("会话已切换或不属于此助手".into());
                }
            }
            let Some(key) = args.get("request_id") else {
                return self.edit_locked(&mut db, f);
            };
            let key = key
                .as_str()
                .filter(|s| !s.trim().is_empty() && s.len() <= 160)
                .ok_or("无效请求编号")?;
            let key = if method == "channel_send" {
                storage::channel_receipt_id(&db.conn, key)?.unwrap_or_else(|| format!("channel:{key}"))
            } else {
                format!("{}:{aid}:{key}", engine.is_some())
            };
            let mut input = args.clone();
            if method.starts_with("routine_") && input["implicit_version"] == true {
                input.as_object_mut().unwrap().remove("version");
            }
            if method == "complete_setup" {
                input.as_object_mut().unwrap().remove("connection");
            }
            if let Some(receipt) = storage::receipt(&db.conn, &key)? {
                if receipt["method"] != method || receipt["input"] != input {
                    return Err("请求编号已用于其他操作".into());
                }
                return serde_json::from_value(receipt["result"].clone()).map_err(|e| e.to_string());
            }
            self.edit_locked(&mut db, |w| {
                let result = f(w)?;
                w.pending_receipts
                    .insert(key, json!({"method":method,"input":input,"result":result}));
                Ok(result)
            })
        })();
        if result.is_err() && matches!(method, "create_assistant" | "rename_agent") {
            if let Some(id) = args["avatarId"].as_str() {
                self.remove_unused_avatar(&db.state, id);
            }
        }
        result
    }

    pub fn sessions(&self, args: &Value) -> Result<Value, String> {
        let db = self.db.lock().unwrap();
        let agents = db.state.members.values().filter(|a| a.owner_id.is_empty());
        let summary = |a: &Member| json!({"session_id":a.session,"agent_id":a.id,"name":a.settings.name,"status":a.status,"busy":a.queue.iter().any(|q| matches!(q.status.as_str(), "sending" | "queued")),"error":a.error});
        if let Some(id) = args.get("session_id") {
            let a = agents
                .into_iter()
                .find(|a| a.session == *id)
                .ok_or("会话不存在或已切换")?;
            let mut result = summary(a);
            let offset = args["after"].as_u64().unwrap_or(0) as usize;
            // Keep the cursor in persisted offsets for existing session readers.
            if offset > a.messages.len() {
                return Err("无效消息游标".into());
            }
            result["messages"] = json!(a.chat_messages_from(offset).map(model::chat_record).collect::<Vec<_>>());
            result["cursor"] = json!(
                a.messages
                    .iter()
                    .position(|m| matches!(m.status.as_str(), "queued" | "sending" | "streaming" | "guiding" | "dispatching" | "paused" | "not_sent" | "deferred" | "accepted"))
                    .unwrap_or(a.messages.len())
            );
            return Ok(result);
        }
        Ok(json!(agents.map(summary).collect::<Vec<_>>()))
    }

    pub fn events(&self, args: &Value) -> Result<Value, String> {
        let db = self.db.lock().unwrap();
        let mut stmt=db.conn.prepare("SELECT id,body FROM events WHERE id>? AND (?='' OR session=?) AND (?='' OR task=?) AND (?='' OR schedule=?) ORDER BY id LIMIT 500").map_err(|e|e.to_string())?;
        let session = text(args, "session_id");
        let task = text(args, "task_id");
        let schedule = text(args, "schedule_id");
        let rows = stmt
            .query_map(
                rusqlite::params![
                    args["after"].as_i64().unwrap_or(0),
                    session,
                    session,
                    task,
                    task,
                    schedule,
                    schedule
                ],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let mut events = vec![];
        for row in rows {
            let (id, body) = row.map_err(|e| e.to_string())?;
            let mut event: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
            event["cursor"] = json!(id);
            events.push(event);
        }
        Ok(json!(events))
    }
}

pub fn record(conn: &Connection, before: &Workspace, after: &Workspace, trace: &mut debug::Trace) -> rusqlite::Result<()> {
    let mut stmt =
        conn.prepare_cached("INSERT INTO events(session,task,schedule,body) VALUES (?,?,?,?)")?;
    let mut log = |kind: &str, session: &str, task: &str, schedule: &str, detail: Value| {
        let body = json!({"at":now(),"kind":kind,"session_id":session,"task_id":task,"schedule_id":schedule,"detail":detail});
        stmt.execute((session, task, schedule, body.to_string()))
            .map(|_| ())
    };
    for a in after.members.values() {
        let old = before.members.get(&a.id);
        if trace.enabled() {
            if old.is_none_or(|p| p.status != a.status || p.error != a.error) {
                trace.push("agent", a.identity(), "", "", &a.status,
                    if a.error.is_empty() { "运行状态" } else { "运行异常" });
            }
            for (i, approval) in a.approvals.iter().enumerate() {
                if old.and_then(|o| o.approvals.get(i)).is_none_or(|p| p.id != approval.id || p.status != approval.status) {
                    trace.push("approval", a.identity(), "", &approval.task_id, &approval.status, "权限确认");
                }
            }
        }
        for (i, m) in a.messages.candidates(old.map(|a| &a.messages)) {
            if old
                .and_then(|a| a.messages.get(i))
                .is_some_and(|p| p.id == m.id && p.status == m.status)
            {
                continue;
            }
            if trace.enabled() {
                let new = old.and_then(|o| o.messages.get(i)).is_none_or(|p| p.id != m.id);
                trace.message(a.identity(), m, new);
            }
            let schedule =
                m.id.trim_start_matches("reply:")
                    .strip_prefix("routine:")
                    .and_then(|v| v.split(':').next())
                    .unwrap_or_default();
            log(
                "message",
                &a.session,
                &m.related_task_id,
                schedule,
                json!({"agent_id":a.identity(),"id":m.id,"status":m.status,"role":m.role}),
            )?;
        }
        for (i, r) in a.routines.iter().enumerate() {
            if old.and_then(|a| a.routines.get(i)).is_some_and(|p| {
                p.plan.version == r.plan.version && p.plan.notification == r.plan.notification
            }) {
                continue;
            }
            let plan = r.view(a);
            log(
                "schedule",
                &a.session,
                "",
                &plan.id,
                json!({"state":plan.state,"version":plan.version,"notification":plan.notification,"next_at":plan.next_at}),
            )?;
        }
    }
    for (i, t) in after.tasks.iter().enumerate() {
        if before.tasks.get(i).is_some_and(|p| {
            p.id == t.id && p.status == t.status && p.revision == t.revision && p.review == t.review
        }) {
            continue;
        }
        if trace.enabled() {
            trace.push("task", &t.requester_id, &t.assignee_id, &t.id, &t.status,
                &format!("委派事项 · 第 {} 轮", t.revision));
        }
        log(
            "task",
            &t.session,
            &t.id,
            "",
            json!({"status":t.status,"revision":t.revision,"error":t.error}),
        )?;
    }
    Ok(())
}
