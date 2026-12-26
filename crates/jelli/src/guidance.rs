use super::*;

pub fn delivered(m: &Message) -> bool {
    !matches!(
        m.status.as_str(),
        "queued"
            | "sending"
            | "streaming"
            | "guiding"
            | "dispatching"
            | "accepted"
            | "unconfirmed"
            | "paused"
            | "not_sent"
            | "saved"
            | "deferred"
            | "outdated"
            | "superseded"
            | "skipped"
            | "cancelled"
            | "failed"
            | "interrupted"
    )
}

impl Workspace {
    pub fn resume_message(&mut self, aid: &str, mid: &str) -> Result<(), String> {
        let member = self.member(aid)?;
        if member.queue.iter().any(|q| q.id == mid) {
            return self.member_mut(aid)?.resume_input(mid);
        }
        let stopped = member.messages.iter().any(|m| m.id == mid && m.role == "user"
            && m.status == "cancelled" && m.status_detail == "执行已停止"
            && m.related_task_id.is_empty() && !m.id.starts_with("ui-event-"));
        if !stopped { return Ok(()); }
        if member.queue.iter().any(|q| matches!(q.status.as_str(), "sending" | "queued")) {
            return Err("请等待当前执行结束".into());
        }
        // Resume the exact retained guidance first. A stopped turn itself was
        // delivered already, so never put its original input back on the queue.
        let paused = member.queue.iter().find(|q| q.parent == mid && q.status == "paused")
            .map(|q| q.id.clone());
        if let Some(paused) = paused {
            self.member_mut(aid)?.resume_input(&paused)?;
        } else {
            self.chat(aid, id(), "继续执行，请先核对当前实际进度，避免重复已完成的操作。".into(),
                mid.into(), String::new(), model::SendMode::Queue)?;
        }
        if let Some(m) = self.member_mut(aid)?.messages.by_id_mut(mid) {
            m.status_detail = "执行已停止，已继续".into();
        }
        Ok(())
    }
}

impl Member {
    pub fn resume_input(&mut self, mid: &str) -> Result<(), String> {
        let Some(index) = self.queue.iter().position(|q| q.id == mid) else { return Ok(()) };
        let q = &self.queue[index];
        if !matches!(q.status.as_str(), "paused" | "not_sent") { return Ok(()); }
        if self.sending() { return Err("请等待当前执行结束".into()); }
        if q.status == "not_sent" {
            self.require_connection()?;
        } else if self.engine_for(Some(q)).0.kernel != "codex" {
            // A manual ACP continuation can retry without native resume support.
            // A Codex recovery must keep its selected fork or original thread.
            self.queue[index].require_resume = false;
        }
        self.delivery(mid, "queued");
        Ok(())
    }

    pub fn delivery(&mut self, mid: &str, status: &str) {
        let Some(q) = self.queue.iter_mut().find(|q| q.id == mid) else {
            return;
        };
        q.status = status.into();
        for m in self
            .messages
            .matching_mut(|m| m.id == mid || q.joined.contains(&m.id))
        {
            if m.role == "agent" {
                let turn = match status {
                    "guided" => Some(&q.parent),
                    "sending" => Some(&q.id),
                    _ => None,
                };
                if let Some(turn) = turn {
                    if turn == &m.id {
                        self.agent_turns.remove(&m.id);
                    } else if !turn.is_empty() {
                        self.agent_turns.insert(m.id.clone(), turn.clone());
                    }
                }
            }
            m.status_detail.clear();
            m.status = if status == "queued" && !q.parent.is_empty() {
                "guiding"
            } else if status == "paused" && m.id != mid {
                "saved"
            } else {
                status
            }
            .into();
        }
    }

    pub fn finish_guidance(&mut self, turn: &Input, outcome: &str) {
        let mut pending = Vec::new();
        let mut uncertain = false;
        let superseded_task = turn.assignment.as_ref().is_some_and(|tid| {
            self.queue
                .iter()
                .any(|other| other.assignment.as_deref() == Some(tid.as_str()) && other.revision > turn.revision)
        });
        self.queue.retain(|q| {
            if q.parent != turn.id {
                return true;
            }
            match q.status.as_str() {
                "accepted" if outcome == "cancelled" => pending.push(q.clone()),
                "dispatching" | "accepted" => {
                    uncertain = true;
                    if let Some(m) = self.messages.by_id_mut(&q.id) {
                        m.status = "unconfirmed".into();
                    }
                }
                "deferred" => {
                    let is_agent = self
                        .messages
                        .iter()
                        .any(|m| m.id == q.id && m.role == "agent");
                    if is_agent && superseded_task {
                        if let Some(m) = self.messages.by_id_mut(&q.id) {
                            m.status = "outdated".into();
                        }
                        return false;
                    }
                    if !is_agent {
                        uncertain = true;
                    }
                    pending.push(q.clone());
                }
                "guiding" => pending.push(q.clone()),
                _ => return true,
            }
            false
        });
        let safe =
            !uncertain && self.status != "stopping" && matches!(outcome, "review" | "continued");
        // A mobile input is revocable until dispatch. Never concatenate it with
        // desktop guidance, or a disconnect could erase one and run the other.
        let mut pending = pending.into_iter().peekable();
        let mut index = 0;
        while let Some(mut next) = pending.next() {
            if !uncertain && next.revision == 0 {
                next.revision = turn.revision;
            }
            let mut text = format!(
                "原任务：\n{}\n上一轮可能已部分执行，请先核对当前实际进度，避免重复已完成的操作，再按以下补充继续：\n{}",
                turn.text, next.text
            );
            let mobile = next.id.starts_with("tg:");
            while let Some(q) = pending.next_if(|q| q.id.starts_with("tg:") == mobile) {
                next.joined.push(q.id);
                text.push_str(&format!("\n{}", q.text));
                next.permission_cap = next.permission_cap.min(q.permission_cap);
            }
            next.text = text;
            next.require_resume = outcome == "continued";
            let mid = next.id.clone();
            self.queue.insert(index, next);
            self.delivery(&mid, if safe { "queued" } else { "paused" });
            index += 1;
        }
    }
}

impl App {
    pub fn guidance(
        &self,
        aid: &str,
        turn: &Input,
        mode: model::Permission,
        direct: bool,
        resumable: bool,
    ) -> Result<Option<Input>, String> {
        let db = self.db.lock().unwrap();
        let a = db.state.member(aid)?;
        if a.status != "running"
            || a.queue.iter().any(|i| i.status == "deferred")
            || a.approvals.iter().any(|p| p.status == "pending")
        {
            return Ok(None);
        }
        let Some(input) = a
            .queue
            .iter()
            .find(|i| i.parent == turn.id && i.status == "guiding")
        else {
            return Ok(None);
        };
        let mid = input.id.clone();
        drop(db);
        self.edit(|w| {
            let a = w.member_mut(aid)?;
            if a.status != "running" || a.approvals.iter().any(|p| p.status == "pending")
                || a.queue.iter().any(|i| i.status == "deferred")
                || !a.queue.iter().any(|i| i.id == turn.id && i.status == "sending")
            {
                return Ok(None);
            }
            // The caller may have disconnected or withdrawn this input
            // between the read-only fast path and the reservation.
            let Some(input) = a.queue.iter().find(|i| {
                i.id == mid && i.parent == turn.id && i.status == "guiding"
            }).cloned() else {
                return Ok(None);
            };
            if (!direct && !resumable) || input.permission_cap < Some(mode) || a.permission < mode {
                a.delivery(&input.id, "deferred");
                return Ok(None);
            }
            if direct {
                a.delivery(&input.id, "dispatching");
            }
            Ok(Some(input))
        })
    }
}
