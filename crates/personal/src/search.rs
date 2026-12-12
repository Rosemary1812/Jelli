use super::*;
use std::path::Path;
use std::collections::HashSet;

fn excerpt(text: &str, query: &str) -> Option<String> {
    let folded = text.to_lowercase();
    let pos = folded.find(query)?;
    let skip = folded[..pos].chars().count().saturating_sub(18);
    let body: String = text.chars().skip(skip).take(100).collect();
    Some(format!("{}{body}", if skip > 0 { "…" } else { "" }))
}

impl Workspace {
    pub fn search(&self, query: &str) -> Vec<SearchHit> {
        let query = query.trim().to_lowercase();
        let mut hits = Vec::new();
        for member in self.members.values().filter(|m| m.owner_id.is_empty()) {
            let a = member.summary();
            let matched = [&a.name, &a.activity, &a.last_message].into_iter()
                .find_map(|s| excerpt(s, &query));
            if let Some(context) = matched {
                hits.push(SearchHit { kind: "agent".into(), agent_id: a.id.clone(), id: a.id,
                    title: a.name, context });
            }
        }
        if query.is_empty() { return hits; }
        let mut seen_files = HashSet::new();
        for m in self.members.values() {
            for msg in m.messages.iter().rev() {
                if m.owner_id.is_empty() && let Some(context) = excerpt(&msg.text, &query) {
                    hits.push(SearchHit { kind: "message".into(), agent_id: m.id.clone(),
                        id: msg.id.clone(), title: context, context: msg.at.clone() });
                }
                for group in &msg.content {
                    if group.kind != "files" || group.version != 1 ||
                        !(group.agent_id.is_empty() || group.agent_id == m.id) { continue; }
                    let Ok(data) = serde_json::from_str::<Value>(&group.data) else { continue };
                    let Some(files) = data["files"].as_array() else { continue };
                    for file in files {
                        let (Some(name), Some(path)) = (file["name"].as_str(), file["path"].as_str()) else { continue };
                        let name = if msg.role == "user" && Path::new(path).file_name().and_then(|s| s.to_str()) == Some(name) {
                            name.split_once('-').filter(|(prefix, _)| !prefix.is_empty() && prefix.bytes().all(|b| b.is_ascii_digit()))
                                .map_or(name, |(_, tail)| tail)
                        } else { name };
                        if !name.to_lowercase().contains(&query) || !seen_files.insert((m.identity(), path.to_owned())) { continue; }
                        hits.push(SearchHit { kind: "file".into(), agent_id: m.identity().into(), id: path.into(),
                            title: name.into(), context: msg.at.clone() });
                    }
                }
            }
        }
        for task in self.tasks.iter().rev() {
            if let Some(context) = [&task.title, &task.goal].into_iter().find_map(|s| excerpt(s, &query)) {
                hits.push(SearchHit { kind: "task".into(), agent_id: task.assignee_id.clone(), id: task.id.clone(),
                    title: task.title.clone(), context });
            }
        }
        hits
    }
}
