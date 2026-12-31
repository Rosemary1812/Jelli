use super::*;
use rusqlite::OptionalExtension;
use std::{mem::take, path::Path};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn open(conn: &Connection, root: &Path) -> Result<Workspace> {
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")?;
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,session TEXT,task TEXT,schedule TEXT,body TEXT);
        CREATE TABLE IF NOT EXISTS agents_workspace(id INTEGER PRIMARY KEY, body TEXT NOT NULL);")?;
    let migrating = tx.query_row(
        "SELECT type FROM sqlite_master WHERE name='agents_workspace'",
        [],
        |r| r.get::<_, String>(0),
    )? == "table";
    let (mut state, previous) = if migrating {
        let raw: Option<String> = tx
            .query_row("SELECT body FROM agents_workspace WHERE id=1", [], |r| {
                r.get(0)
            })
            .optional()?;
        let state = match raw {
            Some(raw) => serde_json::from_str(&raw)?,
            None => {
                let state = Workspace::new(root);
                lifecycle::changed(&tx, None, &state.members[&state.main])?;
                state
            },
        };
        tx.execute_batch(include_str!("storage.sql"))?;
        (state, None)
    } else {
        // A development build accepted offline writes to the export. Never
        // silently apply a pending import over later committed changes.
        if tx.table_exists(None, "workspace_import")? {
            if tx.query_row("SELECT EXISTS(SELECT 1 FROM workspace_import)", [], |r| {
                r.get::<_, bool>(0)
            })? {
                return Err("存在未合并的旧版导入，请保留数据库并核对两份工作区。".into());
            }
            tx.execute_batch("DROP TRIGGER IF EXISTS import_workspace")?;
        }
        let persisted = load(&tx)?;
        (persisted.clone(), Some(persisted))
    };
    state.member(&state.main)?;
    presentation::restore_legacy_attachments(root, &mut state);
    state.recover();
    telegram::recover(&mut state);
    state.reconcile_consultations();
    state.sequence = state.sequence.wrapping_add(1);
    state.exchange_epoch = state.sequence;
    for member in state.members.values_mut() {
        member.history_epoch = state.sequence;
    }
    save(&tx, previous.as_ref(), &mut state)?;
    // Older clients keyed channel receipts by the then-current main agent.
    // Keep those IDs intact, including receipts for agents since removed.
    // Index the JSON string so request IDs containing NUL remain distinct.
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS workspace_channel_requests
         ON workspace_receipts(body -> '$.input.request_id')
         WHERE json_extract(body,'$.method')='channel_send'",
    )?;
    tx.commit()?;
    Ok(state)
}

// Read individual rows instead of materializing a second copy of the entire
// workspace JSON via the export view.
fn load(conn: &Connection) -> Result<Workspace> {
    let raw: String = conn.query_row("SELECT body FROM workspace_meta WHERE id=1", [], |r| {
        r.get(0)
    })?;
    let mut state: Workspace = serde_json::from_str(&raw)?;
    state.sequence =
        conn.query_row("SELECT value FROM workspace_sequence WHERE id=1", [], |r| {
            r.get(0)
        })?;
    let mut stmt = conn.prepare("SELECT id,body,activity,last_active_at FROM workspace_members")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let mut member: Member = serde_json::from_str(&row.get::<_, String>(1)?)?;
        member.activity = row.get(2)?;
        member.last_active_at = row.get(3)?;
        state.members.insert(row.get(0)?, member);
    }
    let mut stmt = conn
        .prepare("SELECT member,position,body FROM workspace_messages ORDER BY member,position")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let member = state.member_mut(row.get_ref(0)?.as_str()?)?;
        if member.messages.len() != row.get::<_, usize>(1)? {
            return Err("消息索引不连续".into());
        }
        member
            .messages
            .push(serde_json::from_str(row.get_ref(2)?.as_str()?)?);
    }
    let mut stmt = conn.prepare("SELECT position,body FROM workspace_tasks ORDER BY position")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        if state.tasks.len() != row.get::<_, usize>(0)? {
            return Err("任务索引不连续".into());
        }
        state
            .tasks
            .push(serde_json::from_str(row.get_ref(1)?.as_str()?)?);
    }
    state.member(&state.main)?;
    Ok(state)
}

pub fn channel_receipt_id(
    conn: &Connection,
    request: &str,
) -> std::result::Result<Option<String>, String> {
    conn.query_row(
        "SELECT id FROM workspace_receipts
         WHERE json_extract(body,'$.method')='channel_send' AND body -> '$.input.request_id'=?",
        [json!(request).to_string()],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn receipt(conn: &Connection, key: &str) -> std::result::Result<Option<Value>, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT body FROM workspace_receipts WHERE id=?",
            [key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    raw.map(|body| serde_json::from_str(&body))
        .transpose()
        .map_err(|e| e.to_string())
}

// Only the unpublished candidate is temporarily disassembled. If any write
// fails the caller discards it and rolls back the events in the same transaction.
pub fn save(
    tx: &rusqlite::Transaction<'_>,
    old: Option<&Workspace>,
    state: &mut Workspace,
) -> Result<()> {
    let mut members = take(&mut state.members);
    let tasks = take(&mut state.tasks);
    if !state.pending_receipts.is_empty() {
        let mut insert = tx.prepare_cached("INSERT INTO workspace_receipts VALUES(?,?)")?;
        for (key, value) in take(&mut state.pending_receipts) {
            insert.execute((key, serde_json::to_string(&value)?))?;
        }
    }
    let sequence = take(&mut state.sequence);
    tx.execute("INSERT INTO workspace_meta VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE body<>excluded.body",[serde_json::to_string(state)?])?;
    tx.execute(
        "INSERT OR REPLACE INTO workspace_sequence VALUES(1,?)",
        [sequence],
    )?;
    if let Some(old) = old {
        for id in old.members.keys().filter(|id| !members.contains_key(*id)) {
            state.exchange_epoch = sequence;
            tx.execute("DELETE FROM workspace_members WHERE id=?", [id])?;
            tx.execute("DELETE FROM workspace_messages WHERE member=?", [id])?;
        }
        if tasks.len() < old.tasks.len() {
            tx.execute(
                "DELETE FROM workspace_tasks WHERE position>=?",
                [tasks.len()],
            )?;
        }
    }
    for (i, task) in tasks.iter().enumerate() {
        if old.and_then(|o| o.tasks.get(i)) != Some(task) {
            tx.execute(
                "INSERT OR REPLACE INTO workspace_tasks VALUES(?,?)",
                (i, serde_json::to_string(task)?),
            )?;
        }
    }
    let mut put = tx.prepare_cached("INSERT OR REPLACE INTO workspace_messages VALUES(?,?,?)")?;
    for (id, member) in &mut members {
        if let Some(before) = old {
            lifecycle::changed(tx, before.members.get(id), member)?;
        }
        member.recovery = None;
        let messages = take(&mut member.messages);
        let activity = take(&mut member.activity);
        let last = take(&mut member.last_active_at);
        tx.execute("INSERT INTO workspace_members VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
            body=excluded.body, activity=excluded.activity, last_active_at=excluded.last_active_at
            WHERE body<>excluded.body OR activity<>excluded.activity OR last_active_at<>excluded.last_active_at",
            (id,serde_json::to_string(member)?,&activity,&last))?;
        let prior = old.and_then(|o| o.members.get(id));
        if prior.is_some_and(|m| m.owner_id != member.owner_id) {
            state.exchange_epoch = sequence;
        }
        let previous = prior.map(|m| &m.messages);
        let old_len = previous.map_or(0, |h| h.len());
        if previous.is_none() || messages.len() < old_len {
            member.history_epoch = sequence;
        }
        if messages.len() < old_len {
            state.exchange_epoch = sequence;
            tx.execute(
                "DELETE FROM workspace_messages WHERE member=? AND position>=?",
                (id, messages.len()),
            )?;
        }
        for (i, message) in messages.candidates(previous) {
            let original = previous.and_then(|h| h.get(i));
            if original != Some(message) {
                if exchange::private(message) || original.is_some_and(exchange::private) {
                    state.exchange_epoch = sequence;
                }
                if i < old_len {
                    member.history_epoch = sequence;
                }
                put.execute((id, i, serde_json::to_string(message)?))?;
            }
        }
        member.messages = messages;
        member.activity = activity;
        member.last_active_at = last;
    }
    state.members = members;
    state.tasks = tasks;
    state.sequence = sequence;
    Ok(())
}

pub fn write_sequence(
    tx: &rusqlite::Transaction<'_>,
    sequence: u32,
) -> std::result::Result<(), String> {
    let rows = tx
        .execute(
            "UPDATE workspace_sequence SET value=? WHERE id=1",
            [sequence],
        )
        .map_err(|e| e.to_string())?;
    if rows != 1 {
        return Err("缺少工作区版本".into());
    }
    Ok(())
}

impl App {
    pub fn update_activity(
        &self,
        aid: &str,
        label: String,
        started: bool,
    ) -> std::result::Result<(), String> {
        let mut db = self.db.lock().unwrap();
        let Database { state, conn, .. } = &mut *db;
        let seq = state.sequence.wrapping_add(1);
        let member = state.member_mut(aid)?;
        let at = now();
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let count = tx
            .execute(
                "UPDATE workspace_members SET activity=?,last_active_at=? WHERE id=?",
                (&label, &at, aid),
            )
            .map_err(|e| e.to_string())?;
        if count != 1 {
            return Err("未找到持久化的 Agent".into());
        }
        write_sequence(&tx, seq)?;
        tx.commit().map_err(|e| e.to_string())?;
        member.in_flight |= started;
        member.activity = label;
        member.last_active_at = at;
        state.sequence = seq;
        self.changes.notify_all();
        Ok(())
    }
}

#[cfg(test)]
pub(crate) use tests::test_app;

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(root: &Path, count: usize) -> App {
        let conn = Connection::open(root.join("personal.sqlite")).unwrap();
        let mut legacy = Workspace::new(root);
        let a = legacy.members.get_mut(&legacy.main).unwrap();
        for i in 0..count {
            a.messages.push(Message {
                id: i.to_string(),
                role: "assistant".into(),
                text: "a".repeat(1024),
                status: "sent".into(),
                ..Default::default()
            });
        }
        legacy
            .pending_receipts
            .insert("old".into(), json!({"result":true}));
        legacy.tasks.push(Task {
            id: "task".into(),
            status: "completed".into(),
            ..Default::default()
        });
        conn.execute(
            "CREATE TABLE agents_workspace(id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agents_workspace VALUES(1,?)",
            [serde_json::to_string(&legacy).unwrap()],
        )
        .unwrap();
        let state = open(&conn, root).unwrap();
        test_app(root, conn, state)
    }

    pub(crate) fn test_app(root: &Path, conn: Connection, state: Workspace) -> App {
        App {
            telegram: Default::default(),
            changes: Default::default(),
            catalogs: Default::default(),
            installs: Default::default(),
            scheduler: mpsc::sync_channel(1).0,
            db: Arc::new(Mutex::new(Database {
                conn,
                state,
                trace: Default::default(),
            })),
            root: root.into(),
            address: Default::default(),
            tokens: Default::default(),
            workspace_approvals: Default::default(),
            controls: Default::default(),
            connections: Default::default(),
        }
    }

    #[test]
    fn channel_retries_follow_the_workspace_even_after_the_previous_main_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let app = fixture(dir.path(), 1);
        let request = "old:\0channel";
        let args = json!({"request_id":request,"text":"hello"});
        {
            let db = app.db.lock().unwrap();
            let receipt = json!({"method":"channel_send","input":args,"result":"original"});
            db.conn
                .execute(
                    "INSERT INTO workspace_receipts VALUES(?,?)",
                    (format!("false:former:{request}"), receipt.to_string()),
                )
                .unwrap();
        }
        let send = |agent: &str, input: &Value| {
            app.mutate("channel_send", input, agent, None, |_| Ok("new".to_owned()))
        };
        let before = app.db.lock().unwrap().state.sequence;
        assert_eq!(send("current", &args).unwrap(), "original");
        assert!(send("current", &json!({"request_id":request,"text":"changed"})).is_err());
        assert_eq!(app.db.lock().unwrap().state.sequence, before);
        let second = json!({"request_id":"old:\0other","text":"hello"});
        assert_eq!(send("current", &second).unwrap(), "new");
        assert_eq!(send("next", &second).unwrap(), "new");
        assert_eq!(app.db.lock().unwrap().state.sequence, before + 1);
    }

    #[test]
    fn migration_and_incremental_edits_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let app = fixture(dir.path(), 3);
        app.edit(|state| {
            let m = state.members.get_mut(&state.main).unwrap();
            m.messages = m
                .messages
                .iter()
                .skip(1)
                .cloned()
                .collect::<Vec<_>>()
                .into();
            m.messages[1].text = "改写".into();
            state.tasks[0].result = "完成".into();
            state.pending_receipts.insert("new".into(), json!("ok"));
            Ok(())
        })
        .unwrap();
        let db = app.db.lock().unwrap();
        let conn = &db.conn;
        assert!(
            conn.execute(
                "INSERT OR REPLACE INTO agents_workspace VALUES(1,?)",
                ["{}"]
            )
            .is_err()
        );
        assert!(
            conn.execute("UPDATE agents_workspace SET body=?", ["{}"])
                .is_err()
        );
        let exported: String = conn
            .query_row("SELECT body FROM agents_workspace", [], |r| r.get(0))
            .unwrap();
        let mut view: Workspace = serde_json::from_str(&exported).unwrap();
        assert_eq!(view.pending_receipts.len(), 2);
        assert_eq!(view.pending_receipts["old"]["result"], true);
        assert_eq!(view.pending_receipts["new"], "ok");
        view.pending_receipts.clear();
        assert_eq!(json!(view), json!(db.state));
        assert_eq!(json!(load(conn).unwrap()), json!(db.state));
        for _ in 0..2 {
            let state = open(conn, dir.path()).unwrap();
            let msgs = &state.members[&state.main].messages;
            assert_eq!(msgs.len(), 2);
            assert_eq!(msgs[0].id, "1");
            assert_eq!(msgs[1].text, "改写");
            assert_eq!(state.tasks[0].result, "完成");
            assert!(state.pending_receipts.is_empty());
            assert_eq!(receipt(conn, "old").unwrap().unwrap()["result"], true);
            assert_eq!(receipt(conn, "new").unwrap().unwrap(), "ok");
        }
    }

    #[test]
    fn failed_migration_preserves_original_document() {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE agents_workspace(id INTEGER PRIMARY KEY,body TEXT NOT NULL);
            INSERT INTO agents_workspace VALUES(1,'broken');",
        )
        .unwrap();
        assert!(open(&conn, dir.path()).is_err());
        let raw: String = conn
            .query_row("SELECT body FROM agents_workspace", [], |r| r.get(0))
            .unwrap();
        assert_eq!(raw, "broken");
        assert!(
            conn.execute(
                "INSERT OR REPLACE INTO agents_workspace VALUES(1,?)",
                ["retry"]
            )
            .is_ok()
        );
    }

    #[test]
    fn activity_is_constant_writes_and_failed_edits_are_atomic() {
        let dir = tempfile::tempdir().unwrap();
        let app = fixture(dir.path(), 100);
        let (aid, before) = {
            let db = app.db.lock().unwrap();
            (db.state.main.clone(), db.conn.total_changes())
        };
        app.update_activity(&aid, "working".into(), true).unwrap();
        let expected = {
            let db = app.db.lock().unwrap();
            assert_eq!(db.conn.total_changes() - before, 2);
            assert!(db.state.members[&aid].in_flight);
            assert_eq!(json!(db.state), json!(load(&db.conn).unwrap()));
            db.conn
                .execute_batch(
                    "CREATE TRIGGER fail_activity BEFORE UPDATE ON workspace_sequence
                BEGIN SELECT RAISE(ABORT,'failed'); END;
                CREATE TRIGGER fail_message BEFORE INSERT ON workspace_messages
                BEGIN SELECT RAISE(ABORT,'failed'); END;",
                )
                .unwrap();
            json!(db.state)
        };
        assert!(app.update_activity(&aid, "lost".into(), false).is_err());
        assert!(
            app.edit(|state| {
                state.tasks.clear();
                state
                    .pending_receipts
                    .insert("rollback".into(), json!("never"));
                state.member_mut(&aid)?.messages.push(Message::default());
                Ok(())
            })
            .is_err()
        );
        let db = app.db.lock().unwrap();
        assert!(receipt(&db.conn, "rollback").unwrap().is_none());
        assert_eq!(json!(db.state), expected);
        assert_eq!(json!(load(&db.conn).unwrap()), expected);
        let events: u32 = db
            .conn
            .query_row("SELECT count(*) FROM events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(events, 0);
    }

    #[test]
    fn epochs_follow_only_rewritten_histories_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let app = fixture(dir.path(), 130);
        let initial = app.db.lock().unwrap().state.clone();
        let aid = &initial.main;
        let first = &initial.members[aid];
        assert_eq!(first.history_epoch, initial.sequence);
        let other = app
            .edit(|w| {
                let mut worker = Member::new(Default::default());
                worker.messages.push(Message {
                    id: "0".into(),
                    text: "other".into(),
                    ..Default::default()
                });
                let other = worker.id.clone();
                w.members.insert(other.clone(), worker);
                w.tasks.push(Task {
                    id: "second".into(),
                    status: "completed".into(),
                    ..Default::default()
                });
                w.member_mut(aid)?.messages.push(Message {
                    id: "new".into(),
                    ..Default::default()
                });
                Ok(other)
            })
            .unwrap();
        let appended = app.db.lock().unwrap().state.clone();
        assert_eq!(appended.members[aid].history_epoch, initial.sequence);
        assert_eq!(appended.members[&other].history_epoch, appended.sequence);
        assert_eq!(
            appended.members[aid]
                .messages
                .candidates(Some(&first.messages))
                .count(),
            3
        );
        app.edit(|w| {
            let history = &mut w.member_mut(aid)?.messages;
            history.by_id_mut("64").unwrap().text = "edited".into();
            w.tasks[1].result = "done".into();
            Ok(())
        })
        .unwrap();
        let db = app.db.lock().unwrap();
        assert_eq!(db.state.members[aid].history_epoch, db.state.sequence);
        assert_eq!(db.state.members[&other].history_epoch, appended.sequence);
        assert_ne!(first.messages[64].text, "edited");
        assert_eq!(
            db.state.members[aid]
                .messages
                .candidates(Some(&appended.members[aid].messages))
                .count(),
            64
        );
        let restarted = open(&db.conn, dir.path()).unwrap();
        assert_eq!(restarted.members[aid].messages[64].text, "edited");
        assert_eq!(restarted.members[&other].messages[0].text, "other");
        assert_eq!(restarted.tasks[1].result, "done");
        assert!(
            restarted
                .members
                .values()
                .all(|a| a.history_epoch == restarted.sequence)
        );
    }

    #[test]
    #[ignore = "manual SQLite activity benchmark"]
    fn activity_scale() {
        for count in [100, 1000, 10000] {
            let dir = tempfile::tempdir().unwrap();
            let app = fixture(dir.path(), count);
            let aid = app.db.lock().unwrap().state.main.clone();
            let mut times = Vec::new();
            for i in 0..11 {
                let start = std::time::Instant::now();
                app.update_activity(&aid, i.to_string(), false).unwrap();
                times.push(start.elapsed());
            }
            times.sort();
            println!("{count} messages: {:?}", times[5]);
            for append in [false, true] {
                let mut times = Vec::new();
                for i in 0..11 {
                    let start = std::time::Instant::now();
                    app.edit(|w| {
                        let member = w.member_mut(&aid)?;
                        if append {
                            member.messages.push(Message {
                                id: format!("new-{i}"),
                                role: "assistant".into(),
                                text: "a".repeat(1024),
                                status: "sent".into(),
                                ..Default::default()
                            });
                        } else {
                            member.settings.name = format!("rename-{i}");
                        }
                        Ok(())
                    })
                    .unwrap();
                    times.push(start.elapsed());
                }
                times.sort();
                println!("{count} messages, append={append}: {:?}", times[5]);
            }
        }
    }
}
