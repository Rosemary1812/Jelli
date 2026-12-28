//! Persist only routing metadata. In particular, never copy prompts, commands,
//! credentials, filesystem paths or raw provider errors to the event stream.
use super::*;

#[derive(Clone, Debug)]
pub struct Recovery {
    pub automatic: bool,
    pub fresh: bool,
    pub fork: Option<(String, String)>,
}

fn config(s: &Settings) -> Value {
    let model = match s.kernel.as_str() {
        "codex" => &s.codex_model,
        "pi" | "claude" => &s.model,
        _ => &s.acp_model,
    };
    json!({"kernel":s.kernel,"provider":s.provider,"model":model,"effort":s.thinking_effort})
}

fn record(conn: &Connection, a: &Member, session: &str, detail: Value) -> rusqlite::Result<()> {
    let body = json!({"kind":"session","at":now(),"session_id":session,
        "task_id":"","schedule_id":"","detail":detail,"agent_id":a.identity(),"member_id":a.id});
    conn.execute(
        "INSERT INTO events(session,task,schedule,body) VALUES(?,'','',?)",
        (session, body.to_string()),
    )?;
    Ok(())
}

pub fn binding(conn: &Connection, a: &Member, event: &Value) -> rusqlite::Result<()> {
    record(
        conn,
        a,
        &a.session,
        json!({"action":"bind","source":"adapter","reason":event["reason"],
        "previous_thread":event["previous"],"thread":event["current"],"config":config(&a.settings)}),
    )
}

pub fn failed_recovery(
    conn: &Connection,
    a: &Member,
    fork: bool,
    error: &str,
) -> rusqlite::Result<()> {
    let reason = if error.ends_with(" already has an active writer") {
        "writer_conflict"
    } else {
        "recovery_failed"
    };
    record(
        conn,
        a,
        &a.session,
        json!({"action":if fork {"fork_failed"} else {"reconnect_failed"},
        "source":"user","reason":reason}),
    )
}

pub fn changed(conn: &Connection, old: Option<&Member>, a: &Member) -> rusqlite::Result<()> {
    for q in a.queue.iter().filter(|q| q.standalone) {
        if let Some(engine) = &q.engine
            && !old.is_some_and(|p| p.queue.iter().any(|v| v.id == q.id))
        {
            record(
                conn,
                a,
                &engine.session,
                json!({"action":"create","source":"scheduler",
                "reason":"standalone_routine","config":config(&engine.settings)}),
            )?;
        }
    }
    if a.status == "error"
        && a.settings.kernel == "codex"
        && a.error.ends_with(" already has an active writer")
        && old.is_none_or(|prev| prev.status != a.status || prev.error != a.error)
    {
        record(
            conn,
            a,
            &a.session,
            json!({"action":"resume_failed","source":"adapter","reason":"writer_conflict"}),
        )?;
    }
    let new_session = old.is_none_or(|p| p.session != a.session);
    let (source, reason) = if let Some(r) = &a.recovery {
        (
            if r.automatic { "adapter" } else { "user" },
            if r.fork.is_some() {
                "writer_conflict"
            } else if r.fresh {
                "fresh_recovery"
            } else {
                "reconnect"
            },
        )
    } else if a.id == channel::COORDINATOR && new_session {
        ("channel", "coordinator")
    } else if let Some(p) = old {
        let (s, t) = (&p.settings, &a.settings);
        if !new_session {
            if s.codex_model == t.codex_model
                && s.model == t.model
                && s.acp_model == t.acp_model
                && s.thinking_effort == t.thinking_effort
                && s.provider == t.provider
                && s.kernel == t.kernel
            {
                return Ok(());
            }
            ("settings", "configuration_changed")
        } else if s.kernel != t.kernel {
            ("settings", "engine_changed")
        } else if s.provider != t.provider {
            ("settings", "provider_changed")
        } else if s.workspace != t.workspace {
            ("settings", "workspace_changed")
        } else if s.acp_name != t.acp_name {
            ("settings", "profile_changed")
        } else if s.acp_command != t.acp_command
            || s.acp_args != t.acp_args
            || s.pi_path != t.pi_path
            || s.codex_path != t.codex_path
        {
            ("settings", "command_changed")
        } else {
            ("settings", "session_reset")
        }
    } else if a.owner_id.is_empty() {
        ("workspace", "assistant_created")
    } else {
        ("delegation", "task_created")
    };
    let fork = a.recovery.as_ref().and_then(|r| r.fork.as_ref());
    let action = if fork.is_some() {
        "fork"
    } else if new_session {
        "create"
    } else {
        "reuse"
    };
    let chars = a
        .queue
        .iter()
        .find(|q| q.status == "handoff")
        .map_or(0, |q| q.text.chars().count());
    record(
        conn,
        a,
        &a.session,
        json!({"action":action,"source":source,"reason":reason,
        "previous_session":old.map(|p| &p.session),"previous_config":old.map(|p| config(&p.settings)),
        "config":config(&a.settings),"previous_thread":fork.map(|p| &p.0),"thread":fork.map(|p| &p.1),
        "handoff_chars":if new_session {chars} else {0}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn session_events_follow_commits_and_do_not_log_prompts() {
        let db = Connection::open_in_memory().unwrap();
        let root = tempfile::tempdir().unwrap();
        let mut w = storage::open(&db, root.path()).unwrap();
        let old = w.clone();
        let a = w.members.get_mut(&w.main).unwrap();
        a.settings.workspace = "private path".into();
        a.start_session("private goal".into());
        let read = || {
            db.query_row(
                "SELECT body FROM events WHERE body->>'kind'='session' ORDER BY id DESC LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )
            .unwrap()
        };
        let tx = db.unchecked_transaction().unwrap();
        storage::save(&tx, Some(&old), &mut w).unwrap();
        let raw = read();
        assert!(!raw.contains("private"));
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["detail"]["reason"], "workspace_changed");
        assert_eq!(
            v["detail"]["previous_session"],
            old.members[&old.main].session
        );
        assert!(v["detail"]["handoff_chars"].as_u64().unwrap() > 0);
        tx.rollback().unwrap();
        assert!(read().contains("assistant_created"));
    }
}
