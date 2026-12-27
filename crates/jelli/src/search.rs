use super::*;
use std::collections::HashSet;
use std::path::Path;

fn excerpt(text: &str, query: &str) -> Option<String> {
    let folded = text.to_lowercase();
    let pos = folded.find(query)?;
    let skip = folded[..pos].chars().count().saturating_sub(18);
    let body: String = text.chars().skip(skip).take(100).collect();
    Some(format!("{}{body}", if skip > 0 { "…" } else { "" }))
}

impl Workspace {
    pub fn search(&self, query: &str) -> Vec<SearchHit> {
        self.search_limited(query, usize::MAX)
    }

    pub fn search_limited(&self, query: &str, limit: usize) -> Vec<SearchHit> {
        let query = query.trim().to_lowercase();
        let mut hits = Vec::new();
        for member in self.members.values().filter(|m| m.owner_id.is_empty()) {
            let a = member.summary();
            let matched = [&a.name, &a.last_message]
                .into_iter()
                .find_map(|s| excerpt(s, &query));
            if let Some(context) = matched {
                hits.push(SearchHit {
                    kind: "agent".into(),
                    agent_id: a.id.clone(),
                    id: a.id,
                    title: a.name,
                    context,
                });
            }
        }
        if query.is_empty() {
            return hits;
        }
        let mut seen_files = HashSet::new();
        let mut message_hits = 0;
        let mut file_hits = 0;
        'members: for m in self.members.values() {
            for msg in m.chat_messages().rev().filter(|m| !exchange::private(m)) {
                if message_hits == limit && file_hits == limit {
                    break 'members;
                }
                if message_hits < limit
                    && m.owner_id.is_empty()
                    && let Some(context) = excerpt(model::chat_text(msg), &query)
                {
                    message_hits += 1;
                    hits.push(SearchHit {
                        kind: "message".into(),
                        agent_id: m.id.clone(),
                        id: msg.id.clone(),
                        title: context,
                        context: msg.at.clone(),
                    });
                }
                if file_hits == limit {
                    continue;
                }
                for group in &msg.content {
                    if file_hits == limit {
                        break;
                    }
                    if group.kind != "files"
                        || group.version != 1
                        || !(group.agent_id.is_empty() || group.agent_id == m.id)
                    {
                        continue;
                    }
                    let Ok(data) = serde_json::from_str::<Value>(&group.data) else {
                        continue;
                    };
                    let Some(files) = data["files"].as_array() else {
                        continue;
                    };
                    for file in files {
                        let (Some(name), Some(path)) =
                            (file["name"].as_str(), file["path"].as_str())
                        else {
                            continue;
                        };
                        let name = if msg.role == "user"
                            && Path::new(path).file_name().and_then(|s| s.to_str()) == Some(name)
                        {
                            name.split_once('-')
                                .filter(|(prefix, _)| {
                                    !prefix.is_empty() && prefix.bytes().all(|b| b.is_ascii_digit())
                                })
                                .map_or(name, |(_, tail)| tail)
                        } else {
                            name
                        };
                        if !name.to_lowercase().contains(&query)
                            || !seen_files.insert((m.identity(), path.to_owned()))
                        {
                            continue;
                        }
                        hits.push(SearchHit {
                            kind: "file".into(),
                            agent_id: m.identity().into(),
                            id: path.into(),
                            title: name.into(),
                            context: msg.at.clone(),
                        });
                        file_hits += 1;
                        if file_hits == limit {
                            break;
                        }
                    }
                }
            }
        }
        let mut task_hits = 0;
        for task in self.tasks.iter().rev() {
            if task_hits == limit {
                break;
            }
            if let Some(context) = [&task.title, &task.goal]
                .into_iter()
                .find_map(|s| excerpt(s, &query))
            {
                task_hits += 1;
                hits.push(SearchHit {
                    kind: "task".into(),
                    agent_id: task.assignee_id.clone(),
                    id: task.id.clone(),
                    title: task.title.clone(),
                    context,
                });
            }
        }
        hits
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excerpt_matches_ascii_and_unicode_with_empty_query() {
        assert_eq!(
            excerpt("SeAsIdE report", "seaside").as_deref(),
            Some("SeAsIdE report")
        );
        assert_eq!(
            excerpt("SeAsIdE report", "").as_deref(),
            Some("SeAsIdE report")
        );
        assert_eq!(
            excerpt("海边的潮汐报告", "潮汐").as_deref(),
            Some("海边的潮汐报告")
        );
        assert_eq!(excerpt("İstanbul", "i").as_deref(), Some("İstanbul"));
        assert!(excerpt("unrelated", "seaside").is_none());
    }

    #[test]
    fn limited_search_bounds_each_result_type_without_changing_unlimited_search() {
        let mut workspace = Workspace::new(Path::new("/tmp"));
        let main = workspace.main.clone();
        for i in 0..3 {
            workspace.member_mut(&main).unwrap().messages.push(Message {
                id: format!("message-{i}"), role: "user".into(), status: "sent".into(),
                text: "seaside".into(),
                content: vec![Presentation {
                    kind: "files".into(), version: 1,
                    data: json!({"files": [{"name": format!("seaside-{i}.txt"), "path": format!("/files/seaside-{i}.txt")}]}).to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            });
        }
        for i in 0..2 {
            workspace.tasks.push(Task {
                id: format!("task-{i}"),
                title: "seaside task".into(),
                ..Default::default()
            });
        }
        let count = |hits: &[SearchHit], kind: &str| hits.iter().filter(|h| h.kind == kind).count();
        let limited = workspace.search_limited("seaside", 1);
        assert_eq!(count(&limited, "message"), 1);
        assert_eq!(count(&limited, "file"), 1);
        assert_eq!(count(&limited, "task"), 1);
        let all = workspace.search("seaside");
        assert_eq!(count(&all, "message"), 3);
        assert_eq!(count(&all, "file"), 3);
        assert_eq!(count(&all, "task"), 2);
    }

    #[test]
    fn searches_past_the_recent_summary_and_keeps_equal_filenames_distinct() {
        let mut workspace = Workspace::new(Path::new("/tmp"));
        let main = workspace.main.clone();
        let other = Member::new(Settings {
            name: "阿青".into(),
            ..Default::default()
        });
        let worker = other.id.clone();
        workspace.members.insert(worker.clone(), other);
        for id in [&main, &worker] {
            let member = workspace.members.get_mut(id).unwrap();
            member.messages.push(Message {
                id: "original".into(),
                role: "user".into(),
                status: "sent".into(),
                text: "上周的航班".into(),
                ..Default::default()
            });
            member.messages.push(Message {
                id: "reply".into(),
                role: "assistant".into(),
                status: "sent".into(),
                text: "需要修改日期".into(),
                reply_to: "original".into(),
                content: vec![Presentation {
                    kind: "files".into(),
                    version: 1,
                    data:
                        json!({"files":[{"name":"行程.md", "path":format!("/files/{id}/行程.md")}]})
                            .to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            });
        }
        workspace.members.get_mut(&worker).unwrap().activity =
            "正在调用 github.create_issue".into();
        assert!(workspace.search("github.create_issue").is_empty());
        assert_eq!(workspace.search("阿青")[0].agent_id, worker);
        assert!(
            workspace
                .search("修改日期")
                .iter()
                .any(|h| h.kind == "agent" && h.agent_id == worker)
        );
        let old = workspace.search("航班");
        assert_eq!(old.len(), 2);
        assert!(
            old.iter()
                .all(|h| h.kind == "message" && h.id == "original")
        );
        let files = workspace.search("行程");
        assert_eq!(files.len(), 2);
        assert_ne!(files[0].id, files[1].id);
        assert_ne!(files[0].agent_id, files[1].agent_id);
        workspace.members.get_mut(&worker).unwrap().messages.clear();
        assert_eq!(workspace.search("行程").len(), 1);
    }
}
