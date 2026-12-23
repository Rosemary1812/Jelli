use super::*;
use std::collections::HashSet;

impl Workspace {
    // Older clients keyed sidebar preferences by the original main Agent.
    pub fn roster_id(&self) -> &str {
        if self.roster_id.is_empty() {
            &self.main
        } else {
            &self.roster_id
        }
    }

    fn roster_member(&self, target: &str) -> Result<&Member, String> {
        self.members
            .get(target)
            .filter(|m| m.owner_id.is_empty())
            .ok_or_else(|| "该 Agent 已不存在，请刷新侧栏后重试".into())
    }

    pub fn set_main_agent(&mut self, target: &str) -> Result<(), String> {
        self.roster_member(target)?.require_connection()?;
        if target != self.main {
            self.reset_channel_coordinator()?;
            if self.roster_id.is_empty() {
                self.roster_id.clone_from(&self.main);
            }
            self.main = target.into();
        }
        Ok(())
    }

    pub fn deletion_target(&self, caller: &str, target: &str) -> Result<&str, String> {
        if caller != self.main {
            return Err("只有当前主 Agent 可以删除其他 Agent".into());
        }
        if target == caller {
            return Err("主 Agent 不能删除自己".into());
        }
        Ok(&self.roster_member(target)?.settings.name)
    }

    pub fn delete_agent(&mut self, target: &str) -> Result<(), String> {
        self.roster_member(target)?;
        if target == self.main {
            return Err("请先在侧栏更换主 Agent，再删除原主 Agent".into());
        }
        let mut blocked = Vec::new();
        let mut removed = HashSet::new();
        for task in &self.tasks {
            if task.requester_id == target || task.assignee_id == target {
                removed.insert(task.id.clone());
                if !matches!(task.status.as_str(), "completed" | "failed" | "cancelled") {
                    blocked.push(format!("请先在聊天中处理事项「{}」", task.title));
                }
            }
        }
        for m in self
            .members
            .values()
            .filter(|m| m.identity() == target || removed.contains(&m.id))
        {
            if m.approvals.iter().any(|a| a.status == "pending") {
                blocked.push(format!("请先在「{}」中处理待确认的请求", m.settings.name));
            }
            if m.in_flight
                || m.queue
                    .iter()
                    .any(|q| matches!(q.status.as_str(), "queued" | "sending"))
            {
                blocked.push(format!(
                    "请等待「{}」回复完成或在聊天中停止执行",
                    m.settings.name
                ));
            }
            if self
                .uncertain_dirs
                .values()
                .flatten()
                .any(|id| m.messages.iter().any(|msg| msg.id == *id))
            {
                blocked.push("请先在聊天中核查中断的执行".into());
            }
            for routine in m.routines.iter().filter(|r| r.plan.enabled) {
                blocked.push(format!("请先在定时任务中暂停「{}」", routine.plan.title));
            }
        }
        let related = |r: &events::EventRule| {
            r.creator_id == target || r.source_agent_id == target || r.target_agent_id == target
        };
        for rule in self.event_rules.iter().filter(|r| related(r) && r.enabled) {
            blocked.push(format!("请先在聊天中要求停用事件规则「{}」", rule.name));
        }
        if !blocked.is_empty() {
            return Err(blocked.join("；"));
        }
        // Remove private execution contexts with the task. Never touch workspace files.
        self.members
            .retain(|id, m| m.identity() != target && !removed.contains(id));
        self.tasks.retain(|t| !removed.contains(&t.id));
        for task in &mut self.tasks {
            if removed.contains(&task.parent_id) {
                task.parent_id.clear();
            }
        }
        self.event_rules.retain(|r| !related(r));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> (Workspace, String) {
        let mut w = Workspace::new(std::path::Path::new("workspace"));
        let other = Member::new(Settings {
            kernel: "pi".into(),
            name: "Pearl".into(),
            ..Default::default()
        });
        let id = other.id.clone();
        w.insert_agent(other).unwrap();
        (w, id)
    }

    #[test]
    fn changing_main_preserves_legacy_roster_and_rebinds_channel() {
        let (mut w, other) = sample();
        let old = w.main.clone();
        let mut raw = json!(w);
        raw.as_object_mut().unwrap().remove("roster_id");
        w = serde_json::from_value(raw).unwrap();
        assert_eq!(w.view(&other).unwrap().roster_id, old);
        let dir = tempfile::tempdir().unwrap();
        w.member_mut(&old).unwrap().settings.kernel = "pi".into();
        w.set_channel_enabled(true).unwrap();
        w.channel_send(dir.path(), &json!({"text":"hello"}))
            .unwrap();
        assert!(w.set_main_agent(&other).is_err());
        assert_eq!(w.main, old);
        assert!(w.delete_agent(&old).is_err());
        assert!(w.set_main_agent(channel::COORDINATOR).is_err());
        assert!(w.delete_agent(channel::COORDINATOR).is_err());
        w.member_mut(channel::COORDINATOR).unwrap().queue.clear();
        w.set_main_agent(&other).unwrap();
        w = serde_json::from_value(json!(w)).unwrap();
        w.recover();
        let snapshot = w.view(&old).unwrap();
        assert_eq!(snapshot.roster_id, old);
        assert_eq!(snapshot.main_agent_id, other);
        assert_eq!(snapshot.agents.len(), 2);
        w.channel_send(dir.path(), &json!({"text":"again"}))
            .unwrap();
        assert_eq!(w.member(channel::COORDINATOR).unwrap().identity(), other);
        assert_eq!(
            w.channel_read().unwrap()["messages"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn deletion_rechecks_both_sides_of_delegation_and_removes_finished_contexts() {
        let (mut w, other) = sample();
        let old = w.main.clone();
        for (from, to) in [(&old, &other), (&other, &old)] {
            let mut worker = Member::new(Settings::default());
            worker.owner_id = to.clone();
            let tid = worker.id.clone();
            w.members.insert(tid.clone(), worker);
            w.tasks.push(Task {
                id: tid,
                requester_id: from.clone(),
                assignee_id: to.clone(),
                title: "research".into(),
                status: "review".into(),
                ..Default::default()
            });
            assert!(w.delete_agent(&other).unwrap_err().contains("research"));
            w.tasks.last_mut().unwrap().status = "completed".into();
        }
        w.delete_agent(&other).unwrap();
        w = serde_json::from_value(json!(w)).unwrap();
        w.recover();
        assert!(w.view(&old).unwrap().tasks.is_empty());
        assert_eq!(w.members.len(), 1);
        assert!(w.search("Pearl").is_empty());
        assert!(w.set_main_agent(&other).is_err());
    }

    #[test]
    fn queued_chat_approval_and_active_schedule_block_deletion() {
        let (mut w, other) = sample();
        let m = w.member_mut(&other).unwrap();
        m.approvals.push(Approval {
            status: "pending".into(),
            ..Default::default()
        });
        m.enqueue(
            id(),
            "hello".into(),
            String::new(),
            "user",
            String::new(),
            None,
        );
        m.create_routine(&json!({"title":"提醒","prompt":"提醒","frequency":"once","in_seconds":1800,"timezone":"Asia/Shanghai"}), model::Permission::Ask, jiff::Timestamp::now()).unwrap();
        let reasons = w.delete_agent(&other).unwrap_err();
        for text in ["待确认", "回复完成", "提醒"] {
            assert!(reasons.contains(text), "{reasons}");
        }
        assert!(w.member(&other).is_ok());
    }
}
