// Only desktop readers page the local transcript. The ordinary snapshot,
// session readers and model context keep their existing projections.
use super::*;
use std::collections::HashSet;

const PAGE_SIZE: usize = 100;

// Match the desktop creationLink predicate, including the presence of a
// top-level Agent in the roster. Old events and failed creations stay hidden.
fn creation_card(state: &Workspace, m: &Message) -> bool {
    m.agent_created
        && m.role == "agent"
        && model::chat_text(m).is_empty()
        && m.related_task_id.is_empty()
        && m.status == "sent"
        && state.members.get(&m.related_agent_id).is_some_and(|agent| agent.owner_id.is_empty())
}

fn page_start(state: &Workspace, member: &Member, end: usize) -> usize {
    member
        .messages
        .iter()
        .take(end)
        .enumerate()
        .rev()
        .filter(|(_, m)| {
            // Many private messages or empty task events can collapse to
            // one card. Do not let them crowd the conversation off screen.
            Member::in_chat(m)
                && !exchange::private(m)
                && (!model::chat_text(m).is_empty()
                    || !m.content.is_empty()
                    || creation_card(state, m)
                    || (m.role == "user"
                        && matches!(
                            m.status.as_str(),
                            "paused" | "unconfirmed" | "failed" | "interrupted"
                        )))
        })
        .nth(PAGE_SIZE - 1)
        .map_or(0, |(i, _)| i)
}

// Rows needed by the file library, cards, cross-agent conversations and
// references that straddle a page boundary. They do not enter the main list.
fn context(member: &Member, start: usize) -> Vec<Message> {
    if start == 0 {
        return vec![];
    }
    let roots: HashSet<_> = member
        .chat_messages_from(start)
        .filter(|m| !m.reply_to.is_empty())
        .map(|m| m.reply_to.as_str())
        .collect();
    member
        .messages
        .iter()
        .take(start)
        .filter(|m| Member::in_chat(m))
        .filter_map(|m| {
            let private = exchange::private(m);
            let quoted = roots.contains(m.id.as_str());
            let delivery = m
                .content
                .iter()
                .any(|c| matches!(c.kind.as_str(), "files" | "pull_request" | "ui"));
            if !private && !quoted && !delivery && m.related_task_id.is_empty() {
                return None;
            }
            let mut row = if private || quoted {
                model::chat_record(m)
            } else {
                Message {
                    id: m.id.clone(),
                    role: m.role.clone(),
                    at: m.at.clone(),
                    related_task_id: m.related_task_id.clone(),
                    related_agent_id: m.related_agent_id.clone(),
                    content: m
                        .content
                        .iter()
                        .filter(|c| matches!(c.kind.as_str(), "files" | "pull_request" | "ui"))
                        .cloned()
                        .collect(),
                    ..Default::default()
                }
            };
            exchange::project(&mut row, &member.id);
            Some(row)
        })
        .collect()
}

fn appended_quotes(member: &Member, start: usize, rows: &[Message]) -> Vec<Message> {
    let mut roots: HashSet<_> = rows
        .iter()
        .filter(|m| !m.reply_to.is_empty())
        .map(|m| m.reply_to.as_str())
        .collect();
    if roots.is_empty() {
        return vec![];
    }
    let mut quotes = Vec::new();
    for m in member.messages.iter().take(start).rev() {
        if roots.remove(m.id.as_str()) && Member::in_chat(m) {
            let mut row = model::chat_record(m);
            exchange::project(&mut row, &member.id);
            quotes.push(row);
        }
        if roots.is_empty() {
            break;
        }
    }
    quotes.reverse();
    quotes
}

impl App {
    pub fn wait_for_change(&self, args: &Value) -> Result<Value, String> {
        let known = args["knownSequence"].as_u64().ok_or("缺少快照版本")?;
        let (db, _) = self
            .changes
            .wait_timeout_while(self.db.lock().unwrap(), Duration::from_secs(5), |db| {
                u64::from(db.state.sequence) == known
            })
            .unwrap();
        Ok(json!(db.state.sequence))
    }

    // A quote needs its root on the first screen, not every earlier reply.
    // Positions count persisted rows, just like the main transcript cursor.
    pub fn read_thread(&self, aid: &str, args: &Value) -> Result<Value, String> {
        let root = required(args, "root")?;
        let before = args["before"].as_u64().ok_or("缺少历史位置")? as usize;
        let db = self.db.lock().unwrap();
        let member = db.state.member(aid)?;
        if args["epoch"] != member.history_epoch || before > member.messages.len() {
            return Ok(Value::Null);
        }
        let mut replies = member
            .messages
            .iter()
            .take(before)
            .enumerate()
            .rev()
            .filter(|(_, m)| m.reply_to == root && Member::in_chat(m) && !exchange::private(m));
        let mut rows = Vec::new();
        let mut start = 0;
        for (i, m) in replies.by_ref().take(PAGE_SIZE) {
            start = i;
            rows.push(model::chat_record(m));
        }
        if replies.next().is_none() {
            start = 0;
        }
        drop(replies);
        drop(db);
        rows.reverse();
        Ok(json!(ThreadPage {
            start: start as u32,
            messages: rows
        }))
    }

    pub fn read_snapshot(&self, aid: &str, args: &Value) -> Result<Value, String> {
        let db = self.db.lock().unwrap();
        let state = &db.state;
        let member = state.member(aid)?;
        let desktop = args["desktop"] == true;
        let older = args["older"] == true;
        let known = args["knownSequence"].as_u64();
        let current = known == Some(u64::from(state.sequence)) && args["agentId"] == aid;
        if desktop && current && !older {
            return Ok(Value::Null);
        }

        let end = member.messages.len();
        let cursor = &args["cursor"];
        let bounds = cursor["start"]
            .as_u64()
            .zip(cursor["end"].as_u64())
            .map(|(a, b)| (a as usize, b as usize))
            .filter(|&(a, b)| a <= b && b <= end && args["agentId"] == aid);
        let same_prefix = bounds.is_some() && cursor["epoch"] == member.history_epoch;
        let (mode, start, range) = if args["probe"] == true {
            ("replace", end, end..end)
        } else if !desktop {
            ("replace", 0, 0..end)
        } else if let Some((start, previous_end)) = bounds {
            if older {
                let from = page_start(state, member, start);
                if same_prefix && current && previous_end == end {
                    ("prepend", from, from..start)
                } else {
                    ("replace", from, from..end)
                }
            } else if same_prefix {
                ("append", start, previous_end..end)
            } else {
                let from = start.min(page_start(state, member, end));
                ("replace", from, from..end)
            }
        } else {
            let latest = page_start(state, member, end);
            let from = args["anchor"]
                .as_str()
                .filter(|id| !id.is_empty())
                .and_then(|id| member.messages.iter().position(|m| m.id == id))
                .map_or(latest, |position| {
                    position.saturating_sub(PAGE_SIZE / 2).min(latest)
                });
            ("replace", from, from..end)
        };
        let rows: Vec<_> = member
            .messages
            .iter()
            .skip(range.start)
            .take(range.len())
            .filter(|m| Member::in_chat(m))
            .map(model::chat_record)
            .collect();
        let local_count = rows.len() as u32;
        // Older clients discard the entire context field when reuse_context is true.
        let reuse_context = mode == "append"
            && (args["supportsContextDelta"] == true || rows.iter().all(|m| m.reply_to.is_empty()));
        let context = if desktop && reuse_context {
            appended_quotes(member, start, &rows)
        } else if desktop {
            context(member, start)
        } else {
            vec![]
        };
        let epoch = member.history_epoch;
        let mut view = state.view_with_messages(aid, rows)?;
        // The local rows and the remote suffix have independent lifetimes.
        // A rename or activity change must not rescan every peer's transcript.
        let reuse_exchanges = mode != "replace"
            && args["includeExchanges"] == true
            && known.is_some_and(|v| {
                (u64::from(state.exchange_epoch)..=u64::from(state.sequence)).contains(&v)
            });
        if reuse_exchanges {
            for row in &mut view.messages {
                exchange::project(row, aid);
            }
        } else if args["includeExchanges"] == true {
            state.add_exchanges(&mut view);
        }
        view.attention = state.attention();
        drop(db);
        match documents::legacy_view(&self.root, aid, std::mem::take(&mut view.memories)) {
            // The desktop displays document errors, but only legacy consumers
            // read memory rows. Keep them out of the desktop bridge.
            Ok(_) if desktop => (),
            Ok(rows) => view.memories = rows,
            Err(error) => {
                if view.error.is_empty() {
                    view.error = error;
                }
            }
        }
        if desktop {
            return Ok(json!(DesktopPage {
                snapshot: view,
                start: start as u32,
                end: end as u32,
                epoch,
                mode: mode.into(),
                local_count,
                context,
                reuse_context,
                reuse_exchanges,
            }));
        }
        let mut snapshot = json!(view);
        snapshot["supports_task_detail"] = json!(true);
        snapshot["daemon_protocol"] = json!(jelli::DAEMON_PROTOCOL);
        snapshot["supports_writer_probe"] = json!(true);
        Ok(snapshot)
    }
}

#[cfg(test)]
mod performance_tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn library_keeps_pages_outside_the_loaded_transcript() {
        let mut state = Workspace::new(std::path::Path::new("/tmp"));
        let aid = state.main.clone();
        let member = state.member_mut(&aid).unwrap();
        member.messages.push(Message {
            role: "assistant".into(),
            content: vec![Presentation {
                kind: "ui".into(),
                agent_id: aid.clone(),
                data: "saved page".into(),
                ..Default::default()
            }],
            ..Default::default()
        });
        for _ in 0..PAGE_SIZE {
            member.messages.push(Message {
                role: "assistant".into(),
                text: "later".into(),
                ..Default::default()
            });
        }
        let member = state.member(&aid).unwrap();
        let start = page_start(&state, member, member.messages.len());
        assert_eq!(start, 1);
        assert_eq!(context(member, start)[0].content[0].data, "saved page");
    }

    #[test]
    fn append_reuses_context_and_fetches_only_new_quoted_roots() {
        let mut state = Workspace::new(std::path::Path::new("/tmp"));
        let aid = state.main.clone();
        let member = state.member_mut(&aid).unwrap();
        for (id, private, attachment, reply_to) in [
            ("root", false, false, ""),
            ("private", true, false, ""),
            ("file", false, true, ""),
            ("current", false, false, ""),
            ("reply", false, false, "root"),
        ] {
            member.messages.push(Message {
                id: id.into(),
                role: "user".into(),
                text: id.into(),
                reply_to: reply_to.into(),
                exchange_from: if private {
                    "sender".into()
                } else {
                    String::new()
                },
                exchange_to: if private {
                    "recipient".into()
                } else {
                    String::new()
                },
                content: if attachment {
                    vec![Presentation {
                        kind: "files".into(),
                        ..Default::default()
                    }]
                } else {
                    vec![]
                },
                ..Default::default()
            });
        }
        let member = state.member(&aid).unwrap();
        assert_eq!(
            context(member, 3)
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["root", "private", "file"]
        );
        assert_eq!(
            appended_quotes(member, 3, &[member.messages[4].clone()])
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["root"]
        );
        assert!(appended_quotes(member, 3, &[member.messages[3].clone()]).is_empty());
    }

    #[test]
    fn snapshot_append_keeps_context_and_sends_only_new_quotes() {
        let root = tempfile::tempdir().unwrap();
        let mut state = Workspace::new(root.path());
        let aid = state.main.clone();
        for i in 0..120 {
            state.member_mut(&aid).unwrap().messages.push(Message {
                id: format!("message-{i}"),
                role: "user".into(),
                status: "sent".into(),
                text: format!("message {i}"),
                content: if i == 10 {
                    vec![Presentation {
                        kind: "files".into(),
                        ..Default::default()
                    }]
                } else {
                    vec![]
                },
                ..Default::default()
            });
        }
        let app = App {
            changes: Default::default(),
            catalogs: Default::default(),
            installs: Default::default(),
            scheduler: mpsc::sync_channel(1).0,
            db: Arc::new(Mutex::new(Database {
                conn: Connection::open_in_memory().unwrap(),
                state,
                trace: Default::default(),
            })),
            root: root.path().into(),
            address: Default::default(),
            tokens: Default::default(),
            workspace_approvals: Default::default(),
            controls: Default::default(),
            connections: Default::default(),
        };
        let initial = app
            .read_snapshot(&aid, &json!({"desktop": true, "agentId": aid}))
            .unwrap();
        assert_eq!(initial["mode"], "replace");
        assert!(
            initial["context"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["id"] == "message-10")
        );
        {
            let mut db = app.db.lock().unwrap();
            db.state.member_mut(&aid).unwrap().messages.push(Message {
                id: "reply".into(),
                role: "user".into(),
                status: "sent".into(),
                text: "reply".into(),
                reply_to: "message-0".into(),
                ..Default::default()
            });
            db.state.sequence += 1;
        }
        let mut request = json!({"desktop": true, "agentId": aid,
            "knownSequence": initial["snapshot"]["sequence"],
            "cursor": {"start": initial["start"], "end": initial["end"], "epoch": initial["epoch"]}
        });
        let legacy = app.read_snapshot(&aid, &request).unwrap();
        assert_eq!(legacy["mode"], "append");
        assert_eq!(legacy["reuse_context"], false);
        assert_eq!(legacy["context"].as_array().unwrap().len(), 2);
        assert_eq!(legacy["context"][0]["text"], "message 0");
        assert_eq!(legacy["context"][1]["id"], "message-10");

        request["supportsContextDelta"] = json!(true);
        let appended = app.read_snapshot(&aid, &request).unwrap();
        assert_eq!(appended["mode"], "append");
        assert_eq!(appended["reuse_context"], true);
        assert_eq!(appended["context"].as_array().unwrap().len(), 1);
        assert_eq!(appended["context"][0]["id"], "message-0");
    }

    #[test]
    fn creation_cards_count_toward_desktop_pages_but_blank_events_do_not() {
        let root = tempfile::tempdir().unwrap();
        let mut state = Workspace::new(root.path());
        let aid = state.main.clone();
        state.member_mut(&aid).unwrap().settings.kernel = "pi".into();
        let mut expected_cards = Vec::new();
        for i in 0..(PAGE_SIZE + 20) {
            let name = format!("Created {i}");
            let created = state.create(&aid, &json!({"name": name})).unwrap();
            let target = created["id"].as_str().unwrap();
            let member = state.member_mut(&aid).unwrap();
            expected_cards.push(member.messages.last().unwrap().id.clone());

            // A persisted pre-v24 blank link has no explicit creation marker.
            let legacy: Message = serde_json::from_value(json!({
                "id": format!("legacy-{i}"), "role": "agent", "text": "",
                "reply_to": "", "status": "sent", "at": "",
                "related_agent_id": target
            })).unwrap();
            assert!(!legacy.agent_created);
            member.messages.push(legacy);
            member.messages.push(Message {
                id: format!("event-{i}"), role: "agent".into(), status: "sent".into(),
                related_agent_id: target.into(), ..Default::default()
            });
            member.messages.push(Message {
                id: format!("failed-{i}"), role: "agent".into(), status: "failed".into(),
                related_agent_id: target.into(), agent_created: true, ..Default::default()
            });
            member.messages.push(Message {
                id: format!("removed-{i}"), role: "agent".into(), status: "sent".into(),
                related_agent_id: "not-in-roster".into(), agent_created: true, ..Default::default()
            });
        }
        let count = state.member(&aid).unwrap().messages.len();
        // A rejected creation must not insert a row, either.
        assert!(state.create(&aid, &json!({"name": "Created 0"})).is_err());
        assert_eq!(state.member(&aid).unwrap().messages.len(), count);
        let app = App {
            changes: Default::default(),
            catalogs: Default::default(),
            installs: Default::default(),
            scheduler: mpsc::sync_channel(1).0,
            db: Arc::new(Mutex::new(Database {
                conn: Connection::open_in_memory().unwrap(),
                state,
                trace: Default::default(),
            })),
            root: root.path().into(),
            address: Default::default(),
            tokens: Default::default(),
            workspace_approvals: Default::default(),
            controls: Default::default(),
            connections: Default::default(),
        };

        let visible_cards = |page: &Value| {
            let db = app.db.lock().unwrap();
            page["snapshot"]["messages"].as_array().unwrap().iter()
                .map(|m| serde_json::from_value::<Message>(m.clone()).unwrap())
                .filter(|m| creation_card(&db.state, m))
                .map(|m| m.id)
                .collect::<Vec<_>>()
        };

        let initial = app.read_snapshot(&aid, &json!({"desktop": true, "agentId": aid})).unwrap();
        assert_eq!(initial["start"], 20 * 5);
        assert_eq!(initial["end"], count);
        assert_eq!(visible_cards(&initial), expected_cards[20..]);

        let older = app.read_snapshot(&aid, &json!({
            "desktop": true, "older": true, "agentId": aid,
            "knownSequence": initial["snapshot"]["sequence"],
            "cursor": {"start": initial["start"], "end": initial["end"], "epoch": initial["epoch"]}
        })).unwrap();
        assert_eq!(older["mode"], "prepend");
        assert_eq!(older["start"], 0);
        let mut all = visible_cards(&older);
        assert_eq!(all, expected_cards[..20]);
        all.extend(visible_cards(&initial));
        assert_eq!(all, expected_cards);
    }

    #[test]
    #[ignore = "manual, reproducible performance comparison"]
    fn search_and_context_benchmark() {
        let mut state = Workspace::new(std::path::Path::new("/tmp"));
        let aid = state.main.clone();
        let member = state.member_mut(&aid).unwrap();
        for i in 0..20_000 {
            member.messages.push(Message {
                id: format!("message-{i}"),
                role: "user".into(),
                text: format!("Seaside tide report number {i} and a short reply"),
                reply_to: if i == 19_999 {
                    "message-100".into()
                } else {
                    String::new()
                },
                content: if i % 50 == 0 {
                    vec![Presentation {
                        kind: "files".into(),
                        version: 1,
                        data: format!(
                            r#"{{"files":[{{"name":"report-{i}.txt","path":"/files/{i}"}}]}}"#
                        ),
                        ..Default::default()
                    }]
                } else {
                    vec![]
                },
                ..Default::default()
            });
        }
        let member = state.member(&aid).unwrap();
        let reply = [member.messages[19_999].clone()];
        for _ in 0..3 {
            std::hint::black_box(state.search("seaside"));
            std::hint::black_box(state.search_limited("seaside", 100));
            std::hint::black_box(context(member, 19_900));
            std::hint::black_box(appended_quotes(member, 19_900, &reply));
        }
        let runs = 20;
        let now = Instant::now();
        for _ in 0..runs {
            std::hint::black_box(state.search("seaside"));
        }
        let unlimited_search_us = now.elapsed().as_micros() / runs;
        let now = Instant::now();
        for _ in 0..runs {
            std::hint::black_box(state.search_limited("seaside", 100));
        }
        let limited_search_us = now.elapsed().as_micros() / runs;
        let unlimited_search_bytes = serde_json::to_vec(&state.search("seaside")).unwrap().len();
        let limited_search_bytes = serde_json::to_vec(&state.search_limited("seaside", 100))
            .unwrap()
            .len();
        eprintln!(
            "search_unlimited_mean_us={unlimited_search_us} search_limited_mean_us={limited_search_us} search_unlimited_bytes={unlimited_search_bytes} search_limited_bytes={limited_search_bytes}"
        );
        let now = Instant::now();
        for _ in 0..runs {
            std::hint::black_box(state.clone());
        }
        eprintln!(
            "workspace_clone_mean_us={}",
            now.elapsed().as_micros() / runs
        );
        let now = Instant::now();
        for _ in 0..runs {
            std::hint::black_box(context(member, 19_900));
        }
        let full_context_us = now.elapsed().as_micros() / runs;
        let now = Instant::now();
        for _ in 0..runs {
            std::hint::black_box(appended_quotes(member, 19_900, &reply));
        }
        let delta_context_us = now.elapsed().as_micros() / runs;
        let full_context_bytes = serde_json::to_vec(&context(member, 19_900)).unwrap().len();
        let delta_context_bytes = serde_json::to_vec(&appended_quotes(member, 19_900, &reply))
            .unwrap()
            .len();
        eprintln!(
            "full_context_mean_us={full_context_us} delta_context_mean_us={delta_context_us} full_context_bytes={full_context_bytes} delta_context_bytes={delta_context_bytes}"
        );
    }
}
