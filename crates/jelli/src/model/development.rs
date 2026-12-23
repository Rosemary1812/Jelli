use super::*;

// Stored with the private worker. Session changes preserve it, and older tasks
// have no development metadata. Nothing here schedules work or grants permission.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Development {
    pub key: String,
    checkpoint: String,
    revision: u32,
}

impl Workspace {
    pub(super) fn development(&self, task: &Task) -> Option<&Development> {
        self.members.get(&task.id)?.development.as_ref()
    }

    pub(super) fn development_start(
        &self,
        from: &str,
        args: &Value,
    ) -> Result<Option<Development>, String> {
        let Some(raw) = args.get("development_key") else {
            return Ok(None);
        };
        if !self.member(from)?.owner_id.is_empty() || args["handoff"] == true {
            return Err("开发跟进须从主对话发起并交回委托方验收".into());
        }
        let key = raw
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 160 && !s.contains(char::is_control))
            .ok_or("开发任务标识无效")?;
        if let Some(t) = self
            .tasks
            .iter()
            .find(|t| t.requester_id == from && self.development(t).is_some_and(|d| d.key == key))
        {
            return Err(format!(
                "该开发任务已登记（id={}，{}），请用 task_read 核对，勿重复派发",
                t.id, t.status
            ));
        }
        Ok(Some(Development {
            key: key.to_owned(),
            checkpoint: String::new(),
            revision: 0,
        }))
    }

    pub fn checkpoint(&mut self, aid: &str, args: &Value) -> Result<Value, String> {
        let note = required(args, "note")?;
        if note.chars().count() > 2000 {
            return Err("进度记录最多 2000 字".into());
        }
        let revision = self
            .tasks
            .iter()
            .find(|t| t.id == aid && t.status == "running")
            .ok_or("仅正在执行的开发任务可记录进度")?
            .revision;
        let worker = self.member_mut(aid)?;
        if worker.status == "stopping"
            || !worker.queue.iter().any(|q| {
                q.status == "sending"
                    && q.assignment.as_deref() == Some(aid)
                    && q.revision == revision
            })
        {
            return Err("事项要求已更新或执行已结束".into());
        }
        let d = worker
            .development
            .as_mut()
            .ok_or("当前事项未登记开发跟进")?;
        d.checkpoint = note;
        d.revision = revision;
        Ok(json!({"id":aid, "revision":revision}))
    }

    pub fn task_record(&self, aid: &str, t: &Task, engine: bool) -> Value {
        let mut record = if engine {
            json!(ModelTask::from(t))
        } else {
            json!(t)
        };
        if (t.requester_id == aid || t.id == aid)
            && let Some(d) = self.development(t)
        {
            record["development"] = json!(d);
            if t.original_goal != t.goal {
                record["original_goal"] = json!(t.original_goal);
            }
        }
        record
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn development_survives_session_change_without_replaying_work() {
        let root = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(root.path());
        let main = w.main.clone();
        w.member_mut(&main).unwrap().settings.kernel = "pi".into();
        let args = json!({"title":"fix", "goal":"修正", "development_key":"repo/123"});
        let start = w.assign(&main, &args, false, false, root.path()).unwrap();
        let tid = text(&start, "id");
        let note = json!({"note":"PR 123, CI pending"});
        assert!(w.checkpoint(&main, &note).is_err());
        assert!(w.checkpoint(&tid, &note).is_err());
        w.member_mut(&tid).unwrap().queue[0].status = "sending".into();
        w.tasks[0].status = "running".into();
        w.checkpoint(&tid, &note).unwrap();
        let handoff = w.outstanding(&main);
        w.member_mut(&main).unwrap().start_session(handoff);
        let mut w: Workspace = serde_json::from_value(json!(w)).unwrap();
        assert!(w.members[&main].queue[0].text.contains("开发跟进"));
        assert!(w.outstanding(&tid).contains("开发执行"));
        assert!(
            w.assign(&main, &args, false, false, root.path())
                .unwrap_err()
                .contains(&tid)
        );
        assert_eq!(w.tasks.len(), 1);
        assert_eq!(w.members[&tid].queue.len(), 1);
        for aid in [&main, &tid] {
            let record = w.task_record(aid, &w.tasks[0], true);
            assert_eq!(record["development"]["checkpoint"], note["note"]);
            assert!(record.get("cwd").is_none());
        }
        assert!(
            w.task_record("other", &w.tasks[0], true)
                .get("development")
                .is_none()
        );
        let q = w.members[&tid].queue[0].clone();
        w.finish(&tid, &q, "证据", "review", "");
        assert_eq!(
            w.members[&main]
                .queue
                .iter()
                .filter(|q| q.status == "queued")
                .count(),
            1
        );
        assert!(w.checkpoint(&tid, &note).is_err());
        assert_eq!(w.tasks[0].status, "review");
        for status in ["cancelled", "completed"] {
            let mut terminal = w.clone();
            terminal.tasks[0].status = status.into();
            let followup = json!({"id":tid, "goal":"补充验证"});
            assert!(terminal.outstanding(&main).is_empty());
            assert!(
                terminal
                    .assign(&main, &args, false, false, root.path())
                    .is_err()
            );
            assert!(
                terminal
                    .assign(&main, &followup, true, false, root.path())
                    .is_err()
            );
            let resumed = terminal
                .assign(&main, &followup, true, true, root.path())
                .unwrap();
            assert_eq!(resumed["id"], tid);
            assert_eq!(terminal.tasks[0].revision, 2);
            let latest = terminal.task_record(&tid, &terminal.tasks[0], true);
            assert_eq!(latest["original_goal"], args["goal"]);
            assert_eq!(latest["goal"], followup["goal"]);
            assert_eq!(latest["development"]["revision"], 1);
        }
    }
}
