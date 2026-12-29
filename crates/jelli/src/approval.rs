use super::*;
use std::time::Instant;

#[derive(Clone)]
pub(super) struct WorkspaceWaiter {
    token: String,
    deadline: Instant,
}

impl WorkspaceWaiter {
    pub(super) fn new(token: &str) -> Self {
        Self {
            token: token.into(),
            deadline: Instant::now() + Duration::from_secs(240),
        }
    }

    pub(super) fn live(&self, app: &App, aid: &str) -> bool {
        app.tokens
            .lock()
            .unwrap()
            .get(&self.token)
            .is_some_and(|a| a == aid)
    }
}

impl Workspace {
    pub(super) fn approval_task_current(&self, task_id: &str, revision: u32) -> bool {
        task_id.is_empty()
            || self.tasks.iter().any(|t| {
                t.id == task_id
                    && t.revision == revision
                    && !matches!(
                        t.status.as_str(),
                        "completed" | "cancelled" | "failed" | "unknown"
                    )
            })
    }
}

impl App {
    pub(crate) fn decide_approval(
        &self,
        aid: &str,
        args: &Value,
        guard: impl FnOnce(&mut Workspace) -> Result<(), String>,
    ) -> Result<Value, String> {
        let id = required(args, "id")?;
        let decision = required(args, "decision")?;
        if !matches!(decision.as_str(), "accept" | "decline" | "acceptForSession") {
            return Err("无效选择".into());
        }
        self.answer_approval(aid, args, true, |w| {
            guard(w)?;
            let pending = w
                .members
                .values()
                .filter(|m| m.id == aid || m.owner_id == aid)
                .any(|m| {
                    m.approvals
                        .iter()
                        .any(|p| p.id == id && p.status == "pending")
                });
            if !pending {
                return Err("请求已过期".into());
            }
            Ok(())
        })?;
        Ok(json!(true))
    }

    pub(super) fn answer_approval(
        &self,
        aid: &str,
        args: &Value,
        user: bool,
        guard: impl FnOnce(&mut Workspace) -> Result<(), String>,
    ) -> Result<Value, String> {
        // Pin the existing receivers without nesting the registry and database
        // locks. A replacement turn must never receive this decision. The guard,
        // pending check, answer, event and follow-up share one durable edit.
        let controls = self.controls.lock().unwrap().clone();
        let out = self.edit(|w| {
            guard(w)?;
            let (control, out) = w.answer_approval(aid, args, user)?;
            if let Some((target, key, decision)) = control {
                let member = w.member(&target)?;
                if member.status != "running" || (member.id != aid && member.owner_id != aid) {
                    return Err("请求已过期".into());
                }
                let request = member
                    .approvals
                    .iter()
                    .find(|p| p.id == key)
                    .ok_or("请求已过期")?;
                if !w.approval_task_current(&request.task_id, request.task_revision) {
                    return Err("请求已过期".into());
                }
                if request.method.starts_with("workspace/") {
                    let waiters = self.workspace_approvals.lock().unwrap();
                    let waiter = waiters.get(&key).ok_or("请求已过期")?;
                    if !waiter.live(self, &target) || Instant::now() >= waiter.deadline {
                        return Err("请求已过期".into());
                    }
                } else {
                    // Check for a disconnected engine before committing. Its receiver
                    // waits for the database lock and ignores rolled-back wake-ups.
                    controls
                        .get(&target)
                        .ok_or("Agent 未连接")?
                        .send(runtime::Control::Approval(key, decision))
                        .map_err(|_| "Agent 已断开")?;
                }
            }
            Ok(out)
        })?;
        drop(controls);
        self.wake_pending();
        Ok(out)
    }

    pub(super) fn approval_committed(&self, aid: &str, key: &str, decision: &str) -> bool {
        let db = self.db.lock().unwrap();
        db.state.member(aid).is_ok_and(|member| {
            member.status == "running"
                && member.approvals.iter().any(|p| {
                    p.id == key
                        && p.status == decision
                        && db.state.approval_task_current(&p.task_id, p.task_revision)
                })
        })
    }

    // The committed request is the only source of truth for workspace actions.
    // Expiration and user decisions compete for the same pending state under db.
    pub(super) fn wait_for_workspace_approval(
        &self,
        aid: &str,
        key: &str,
        waiter: &WorkspaceWaiter,
    ) -> Result<(), String> {
        let mut db = self.db.lock().unwrap();
        loop {
            let member = db.state.member(aid)?;
            let request = member
                .approvals
                .iter()
                .find(|p| p.id == key)
                .ok_or("请求已过期")?;
            let live = member.status == "running"
                && waiter.live(self, aid)
                && db
                    .state
                    .approval_task_current(&request.task_id, request.task_revision);
            if request.status == "accept" && live {
                return Ok(());
            }
            if request.status != "pending" {
                return Err("用户未授权此操作或回合已结束".into());
            }
            let remaining = waiter.deadline.saturating_duration_since(Instant::now());
            if !live || remaining.is_zero() {
                self.edit_locked(&mut db, |w| {
                    let request = w
                        .member_mut(aid)?
                        .approvals
                        .iter_mut()
                        .find(|p| p.id == key)
                        .ok_or("请求已过期")?;
                    request.status = "expired".into();
                    Ok(())
                })?;
                return Err("用户未授权此操作或回合已结束".into());
            }
            db = self
                .changes
                .wait_timeout(db, remaining.min(Duration::from_millis(200)))
                .unwrap()
                .0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::Barrier, thread};
    use tempfile::TempDir;

    fn fixture() -> (TempDir, App, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_owned();
        let conn = Connection::open(database_path(&root)).unwrap();
        let state = storage::open(&conn, &root).unwrap();
        let aid = state.main.clone();
        let app = App {
            db: Arc::new(Mutex::new(Database {
                state,
                conn,
                trace: Default::default(),
            })),
            root,
            scheduler: mpsc::sync_channel(1).0,
            telegram: Default::default(),
            catalogs: Default::default(),
            installs: Default::default(),
            address: Default::default(),
            changes: Default::default(),
            tokens: Default::default(),
            workspace_approvals: Default::default(),
            controls: Default::default(),
            connections: Default::default(),
        };
        (dir, app, aid)
    }

    fn pending(app: &App, aid: &str, method: &str, options: &[&str]) -> String {
        let key = id();
        app.edit(|w| {
            let m = w.member_mut(aid)?;
            m.status = "running".into();
            m.approvals.push(Approval {
                id: key.clone(),
                method: method.into(),
                status: "pending".into(),
                options: options.iter().map(|s| s.to_string()).collect(),
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        key
    }

    fn connect(app: &App, aid: &str) -> mpsc::Receiver<runtime::Control> {
        let (tx, rx) = mpsc::channel();
        app.controls.lock().unwrap().insert(aid.into(), tx);
        rx
    }

    #[test]
    fn simultaneous_desktop_and_remote_decisions_have_one_winner() {
        let (_dir, app, aid) = fixture();
        let key = pending(&app, &aid, "confirm", &["accept", "decline"]);
        let rx = connect(&app, &aid);
        let start = Barrier::new(2);
        let (desktop, remote) = thread::scope(|scope| {
            let desktop = scope.spawn(|| {
                start.wait();
                app.api(
                    "approval",
                    &json!({"id":key,"decision":"decline"}),
                    None,
                    None,
                )
            });
            start.wait();
            let remote = app.decide_approval(&aid, &json!({"id":key,"decision":"accept"}), |w| {
                w.channel_enabled = true;
                Ok(())
            });
            (desktop.join().unwrap(), remote)
        });
        assert_ne!(desktop.is_ok(), remote.is_ok());
        let runtime::Control::Approval(id, decision) = rx.try_recv().unwrap() else {
            panic!()
        };
        assert_eq!(id, key);
        assert_eq!(decision, if remote.is_ok() { "accept" } else { "decline" });
        assert!(app.approval_committed(&aid, &key, &decision));
        assert!(rx.try_recv().is_err());
        let db = app.db.lock().unwrap();
        assert_eq!(db.state.channel_enabled, remote.is_ok());
        assert_eq!(
            db.state
                .event_log
                .iter()
                .filter(|e| e.event_type == "approval_answered")
                .count(),
            1
        );
    }

    #[test]
    fn disconnected_engine_and_failed_commit_never_authorize_an_action() {
        let (_dir, app, aid) = fixture();
        let key = pending(&app, &aid, "confirm", &[]);
        let args = json!({"id":key,"decision":"accept"});
        let connected = connect(&app, &aid);
        for malformed in [json!({"id":key}), json!({"id":key,"decision":"invalid"})] {
            assert!(app.api("approval_answer", &malformed, None, None).is_err());
        }
        assert!(connected.try_recv().is_err());
        drop(connected);
        assert!(app.api("approval_answer", &args, None, None).is_err());
        let rx = connect(&app, &aid);
        app.db
            .lock()
            .unwrap()
            .conn
            .execute_batch("PRAGMA query_only=ON")
            .unwrap();
        assert!(
            app.decide_approval(&aid, &args, |w| {
                w.channel_enabled = true;
                Ok(())
            })
            .is_err()
        );
        assert!(!app.approval_committed(&aid, &key, "accept"));
        {
            let db = app.db.lock().unwrap();
            db.conn.execute_batch("PRAGMA query_only=OFF").unwrap();
            assert!(!db.state.channel_enabled);
            assert!(db.state.event_log.is_empty());
            assert_eq!(db.state.members[&aid].approvals[0].status, "pending");
        }
        app.api(
            "approval",
            &json!({"id":key,"decision":"decline"}),
            None,
            None,
        )
        .unwrap();
        let mut actual = vec![];
        for wake in rx.try_iter() {
            if let runtime::Control::Approval(id, decision) = wake
                && app.approval_committed(&aid, &id, &decision)
            {
                actual.push(decision)
            }
        }
        assert_eq!(actual, ["decline"]);
    }

    #[test]
    fn guard_owner_and_offered_decisions_are_checked_before_consuming() {
        let (_dir, app, aid) = fixture();
        let key = pending(&app, &aid, "confirm", &["acceptForSession", "cancel"]);
        let rx = connect(&app, &aid);
        let args = json!({"id":key,"decision":"acceptForSession"});
        assert!(
            app.decide_approval("wrong-owner", &args, |_| Ok(()))
                .is_err()
        );
        assert!(
            app.decide_approval(&aid, &args, |_| Err("已解绑".into()))
                .is_err()
        );
        assert!(
            app.api(
                "approval",
                &json!({"id":key,"decision":"accept"}),
                None,
                None
            )
            .is_err()
        );
        assert!(rx.try_recv().is_err());
        app.decide_approval(&aid, &args, |_| Ok(())).unwrap();
        assert!(app.approval_committed(&aid, &key, "acceptForSession"));
        let key = pending(&app, &aid, "confirm", &["decline", "cancel"]);
        for decision in ["accept", "acceptForSession", "unknown"] {
            assert!(
                app.decide_approval(&aid, &json!({"id":key,"decision":decision}), |_| Ok(()))
                    .is_err()
            );
        }
        app.decide_approval(&aid, &json!({"id":key,"decision":"decline"}), |_| Ok(()))
            .unwrap();
        assert!(app.approval_committed(&aid, &key, "decline"));
    }

    #[test]
    fn task_question_accepts_a_choice_or_free_text_once_even_after_its_turn() {
        let (_dir, app, aid) = fixture();
        for answer in ["JSON", "请同时提供表格"] {
            let question = app
                .edit(|w| {
                    w.task_ask(
                        &aid,
                        &json!({"question":"什么格式？","options":["JSON","CSV"],"sensitive":true}),
                    )
                })
                .unwrap();
            let args = json!({"id":question["approval_id"],"decision":"accept","answer":answer});
            app.decide_approval(&aid, &args, |_| Ok(())).unwrap();
            assert!(app.api("approval", &args, None, None).is_err());
            let db = app.db.lock().unwrap();
            let m = &db.state.members[&aid];
            assert_eq!(m.approvals.last().unwrap().status, "answered");
            assert_eq!(m.approvals.last().unwrap().answer, answer);
            assert_eq!(
                m.queue.iter().filter(|q| q.text.ends_with(answer)).count(),
                1
            );
        }
    }

    #[test]
    fn owner_routes_to_the_child_engine_and_cannot_reopen_a_stale_question() {
        let (_dir, app, aid) = fixture();
        let task = app
            .edit(|w| {
                let m = w.member_mut(&aid)?;
                m.settings.kernel = "pi".into();
                m.permission = model::Permission::Full;
                let task = w.assign(
                    &aid,
                    &json!({"title":"格式","goal":"导出数据"}),
                    false,
                    false,
                    &app.root,
                )?;
                required(&task, "id")
            })
            .unwrap();
        let engine = connect(&app, &task);
        let key = pending(&app, &task, "confirm", &[]);
        let args = json!({"id":key,"decision":"accept"});
        app.decide_approval(&aid, &args, |_| Ok(())).unwrap();
        assert!(
            matches!(engine.try_recv(), Ok(runtime::Control::Approval(id, answer)) if id == key && answer == "accept")
        );

        let question = app
            .edit(|w| {
                let q = w.task_ask(&task, &json!({"question":"选择哪种格式？"}))?;
                w.tasks.iter_mut().find(|t| t.id == task).unwrap().revision += 1;
                Ok(q)
            })
            .unwrap();
        let args = json!({"id":question["approval_id"],"decision":"accept","answer":"CSV"});
        let err = app.decide_approval(&aid, &args, |_| Ok(())).unwrap_err();
        assert!(err.contains("旧版本"), "{err}");
        let db = app.db.lock().unwrap();
        assert!(
            !db.state.members[&task]
                .queue
                .iter()
                .any(|q| q.text.contains("CSV"))
        );
    }

    #[test]
    fn workspace_waits_for_committed_decision_and_rejects_late_clicks() {
        let (_dir, app, aid) = fixture();
        app.tokens
            .lock()
            .unwrap()
            .insert("turn".into(), aid.clone());
        app.edit(|w| {
            let m = w.member_mut(&aid)?;
            m.status = "running".into();
            m.effective_permission = Some(model::Permission::Ask);
            m.enqueue(
                id(),
                "test".into(),
                "test".into(),
                "user",
                String::new(),
                None,
            );
            m.queue.last_mut().unwrap().status = "sending".into();
            Ok(())
        })
        .unwrap();
        for decision in ["accept", "decline"] {
            thread::scope(|scope| {
                let request = scope.spawn(|| {
                    app.approve_workspace(&aid, "turn", "agent_update_profile", &json!({}))
                });
                let (db, _) = app
                    .changes
                    .wait_timeout_while(app.db.lock().unwrap(), Duration::from_secs(3), |db| {
                        !db.state.members[&aid]
                            .approvals
                            .iter()
                            .any(|p| p.status == "pending")
                    })
                    .unwrap();
                let key = db.state.members[&aid].approvals.last().unwrap().id.clone();
                drop(db);
                let args = json!({"id":key,"decision":decision});
                let result = app.decide_approval(&aid, &args, |_| Ok(()));
                if result.is_err() {
                    app.tokens.lock().unwrap().clear();
                }
                result.unwrap();
                assert!(app.api("approval", &args, None, None).is_err());
                assert_eq!(request.join().unwrap().is_ok(), decision == "accept");
                assert!(app.workspace_approvals.lock().unwrap().is_empty());
            });
        }

        let key = pending(&app, &aid, "workspace/agent_create", &[]);
        let expired = WorkspaceWaiter {
            token: "turn".into(),
            deadline: Instant::now(),
        };
        app.workspace_approvals
            .lock()
            .unwrap()
            .insert(key.clone(), expired.clone());
        let args = json!({"id":key,"decision":"accept"});
        assert!(app.decide_approval(&aid, &args, |_| Ok(())).is_err());
        assert!(
            app.wait_for_workspace_approval(&aid, &key, &expired)
                .is_err()
        );
        assert_eq!(
            app.db.lock().unwrap().state.members[&aid]
                .approvals
                .last()
                .unwrap()
                .status,
            "expired"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_new_task_revision_releases_engine_and_workspace_waiters_then_stops_normally() {
        let (_dir, app, aid) = fixture();
        let pi = app.root.join("pi");
        fs::write(
            &pi,
            r#"#!/bin/sh
set -eu
read -r state
echo '{"type":"response","id":"state","success":true}'
read -r prompt
if [ -f replies ]; then
    echo '{"type":"extension_ui_request","id":"current","method":"confirm"}'
    read -r stop
    echo "$stop" >> replies
    read -r cancelled
    echo "$cancelled" >> replies
    echo '{"type":"agent_settled","aborted":true}'
else
    for request in initial late; do
        printf '{"type":"extension_ui_request","id":"%s","method":"confirm"}\n' "$request"
        read -r reply
        echo "$reply" >> replies
    done
    echo '{"type":"agent_settled"}'
fi
"#,
        )
        .unwrap();
        fs::set_permissions(&pi, fs::Permissions::from_mode(0o700)).unwrap();
        let task = app
            .edit(|w| {
                let m = w.member_mut(&aid)?;
                m.settings.kernel = "pi".into();
                m.settings.pi_path = pi.to_string_lossy().into();
                m.settings.workspace = app.root.to_string_lossy().into();
                let task = w.assign(
                    &aid,
                    &json!({"title":"汇总","goal":"第一个要求"}),
                    false,
                    true,
                    &app.root,
                )?;
                required(&task, "id")
            })
            .unwrap();
        let dispatch = || {
            let (tx, rx) = mpsc::channel();
            tx.send(()).unwrap();
            drop(tx);
            runtime::schedule(app.clone(), rx);
        };
        let wait = |ready: fn(&Member) -> bool| {
            let (db, timed) = app
                .changes
                .wait_timeout_while(app.db.lock().unwrap(), Duration::from_secs(5), |db| {
                    !ready(&db.state.members[&task])
                })
                .unwrap();
            let m = db.state.members[&task].clone();
            drop(db);
            assert!(!timed.timed_out(), "status={} error={}", m.status, m.error);
            m
        };
        dispatch();
        let m = wait(|m| m.approvals.len() == 1);
        assert_eq!(m.approvals[0].task_revision, 1);
        let token = app
            .tokens
            .lock()
            .unwrap()
            .iter()
            .find(|(_, id)| **id == task)
            .unwrap()
            .0
            .clone();
        thread::scope(|scope| {
            let action = scope
                .spawn(|| app.approve_workspace(&task, &token, "agent_update_profile", &json!({})));
            let pending = wait(|m| m.approvals.len() == 2);
            assert_eq!(pending.approvals[1].task_revision, 1);
            app.edit(|w| {
                w.chat(
                    &aid,
                    id(),
                    "新要求".into(),
                    String::new(),
                    task.clone(),
                    model::SendMode::Queue,
                )
            })
            .unwrap();
            assert!(action.join().unwrap().is_err());
            for p in &pending.approvals {
                assert!(
                    app.decide_approval(&aid, &json!({"id":p.id,"decision":"accept"}), |_| Ok(()))
                        .is_err()
                );
            }
        });
        let m = wait(|m| !m.sending());
        assert_eq!(m.approvals.len(), 2);
        assert!(m.approvals.iter().all(|p| p.status == "expired"));
        assert!(
            m.queue
                .iter()
                .any(|q| q.revision == 2 && q.status == "queued")
        );
        dispatch();
        let m = wait(|m| m.approvals.len() == 3);
        assert_eq!(m.approvals[2].task_revision, 2);
        // A late workspace RPC from the previous engine cannot attach itself to v2.
        assert!(
            app.approve_workspace(&task, &token, "agent_update_profile", &json!({}))
                .is_err()
        );
        assert_eq!(
            app.db.lock().unwrap().state.members[&task].approvals.len(),
            3
        );
        app.api(
            "task_stop",
            &json!({"id":task,"request_id":id()}),
            None,
            None,
        )
        .unwrap();
        let stale = json!({"id":m.approvals[2].id,"decision":"accept"});
        assert!(app.decide_approval(&aid, &stale, |_| Ok(())).is_err());
        let m = wait(|m| !m.sending());
        assert_eq!(m.approvals[2].status, "expired");
        assert_eq!(app.db.lock().unwrap().state.tasks[0].status, "cancelled");
        let replies: Vec<Value> = fs::read_to_string(app.root.join("replies"))
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(replies.len(), 4);
        for (reply, name) in replies.iter().zip(["initial", "late"]) {
            assert_eq!(reply["id"], name);
            assert_eq!(reply["confirmed"], false);
            assert_eq!(reply["cancelled"], true);
        }
        assert_eq!(replies[2]["type"], "abort");
        assert_eq!(replies[3]["id"], "current");
        assert_eq!(replies[3]["confirmed"], false);
        assert_eq!(replies[3]["cancelled"], true);
    }
}
