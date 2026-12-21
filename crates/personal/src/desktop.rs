// Only desktop readers page the local transcript. The ordinary snapshot,
// session readers and model context keep their existing projections.
use super::*;
use std::collections::HashSet;

const PAGE_SIZE: usize = 100;

fn page_start(member: &Member, end: usize) -> usize {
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
                .any(|c| matches!(c.kind.as_str(), "files" | "pull_request"));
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
                        .filter(|c| matches!(c.kind.as_str(), "files" | "pull_request"))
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
                let from = page_start(member, start);
                if same_prefix && current && previous_end == end {
                    ("prepend", from, from..start)
                } else {
                    ("replace", from, from..end)
                }
            } else if same_prefix {
                ("append", start, previous_end..end)
            } else {
                let from = start.min(page_start(member, end));
                ("replace", from, from..end)
            }
        } else {
            let latest = page_start(member, end);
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
        let reuse_context = mode == "append" && rows.iter().all(|m| m.reply_to.is_empty());
        let context = if desktop && !reuse_context {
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
        snapshot["daemon_protocol"] = json!(personal::DAEMON_PROTOCOL);
        Ok(snapshot)
    }
}
