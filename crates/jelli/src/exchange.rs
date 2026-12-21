// Desktop projection only. A model's own history must never gain extra records
// because the user can inspect both sides of a conversation.
use super::*;

pub fn private(m: &Message) -> bool {
    (!m.exchange_from.is_empty() && !m.exchange_to.is_empty()) || legacy_incoming(m)
}

// Before explicit recipients, authored direct messages carried the sender.
// Task handoffs / answers also carry an agent ID, but have an associated task.
// Ordinary assistant replies are ambiguous and stay in the user's chat.
fn legacy_incoming(m: &Message) -> bool {
    m.exchange_from.is_empty()
        && m.exchange_to.is_empty()
        && m.role == "agent"
        && m.agent_prose
        && !m.related_agent_id.is_empty()
        && m.related_task_id.is_empty()
}

pub(crate) fn project(m: &mut Message, owner: &str) {
    if legacy_incoming(m) {
        m.exchange_from.clone_from(&m.related_agent_id);
        m.exchange_to = owner.to_owned();
    }
}

impl Workspace {
    pub fn add_exchanges(&self, view: &mut Snapshot) {
        let selected = view.selected_agent_id.as_str();
        for m in &mut view.messages {
            project(m, selected);
        }
        for member in self.members.values().filter(|a| a.id != selected) {
            for m in member.chat_messages().filter(|m| private(m)) {
                if m.exchange_from != selected
                    && m.exchange_to != selected
                    && !(legacy_incoming(m)
                        && (member.identity() == selected || m.related_agent_id == selected))
                {
                    continue;
                }
                let mut row = model::chat_record(m);
                project(&mut row, member.identity());
                // Caller-supplied IDs need only be unique within the owning member.
                row.id = format!("exchange:{}:{}", member.id, m.id);
                view.messages.push(row);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_chats_share_only_their_exchange_after_reload() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let a = w.main.clone();
        w.member_mut(&a).unwrap().settings.name = "A".into();
        w.member_mut(&a).unwrap().settings.kernel = "pi".into();
        let b = text(
            &w.create(&a, &json!({"name":"B","kernel":"codex"})).unwrap(),
            "id",
        );
        let c = text(
            &w.create(&a, &json!({"name":"C","kernel":"codex"})).unwrap(),
            "id",
        );
        let owner = w.member_mut(&b).unwrap();
        owner.messages.push(Message {
            id: "legacy".into(),
            role: "agent".into(),
            agent_prose: true,
            related_agent_id: a.clone(),
            text: "private request".into(),
            ..Default::default()
        });
        owner.messages.push(Message {
            id: "answer".into(),
            role: "assistant".into(),
            exchange_from: b.clone(),
            exchange_to: a.clone(),
            text: "private answer".into(),
            ..Default::default()
        });
        owner.messages.push(Message {
            id: "report".into(),
            role: "assistant".into(),
            text: "user report".into(),
            ..Default::default()
        });
        let restored: Workspace = serde_json::from_value(json!(w)).unwrap();
        for who in [&a, &b, &c] {
            let mut view = restored.view(who).unwrap();
            restored.add_exchanges(&mut view);
            let rows = view
                .messages
                .iter()
                .filter(|m| private(m))
                .collect::<Vec<_>>();
            if who == &c {
                assert!(rows.is_empty());
                continue;
            }
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0].exchange_from, a);
            assert_eq!(rows[1].exchange_from, b);
            assert_eq!(
                view.messages.iter().any(|m| m.text == "user report"),
                who == &b
            );
        }
        assert!(restored.search("private").is_empty());
        assert!(
            restored
                .view(&a)
                .unwrap()
                .messages
                .iter()
                .all(|m| !private(m))
        );
    }
}
