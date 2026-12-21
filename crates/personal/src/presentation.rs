use super::*;
use serde::Deserialize;
use std::os::unix::fs::OpenOptionsExt;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileInput {
    path: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FilesInput {
    files: Vec<FileInput>,
    #[serde(default)]
    caption: String,
}
fn file_kind(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "bmp" => "image",
        "mp4" | "mov" | "m4v" | "webm" => "video",
        "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg" => "audio",
        _ => "file",
    }
}
// The member owns its conversation. A file presented during a delegated turn also
// belongs in the direct requester's library, even after the task has finished.
impl Workspace {
    pub(crate) fn delegated_files(&self, requester: &str) -> Vec<Message> {
        use std::collections::HashSet;
        let mut tasks_by_worker: HashMap<&str, HashSet<&str>> = HashMap::new();
        for task in self
            .tasks
            .iter()
            .filter(|t| t.requester_id == requester && self.executor(t) != requester
                && (!t.handoff || t.assignee_id == requester))
        {
            tasks_by_worker
                .entry(self.executor(task))
                .or_default()
                .insert(&task.id);
        }
        let mut deliveries = Vec::new();
        for (worker, tasks) in tasks_by_worker {
            let Some(member) = self.members.get(worker) else {
                continue;
            };
            for message in &member.messages {
                if message.role != "assistant" || !tasks.contains(message.related_task_id.as_str())
                {
                    continue;
                }
                let content: Vec<_> = message
                    .content
                    .iter()
                    .filter(|p| {
                        p.kind == "files" && (p.agent_id.is_empty()
                            || p.agent_id == worker || p.agent_id == member.identity())
                    })
                    .cloned()
                    .map(|mut group| {
                        group.agent_id = member.identity().to_owned();
                        group
                    })
                    .collect();
                if !content.is_empty() {
                    deliveries.push(Message {
                        id: message.id.clone(),
                        at: message.at.clone(),
                        content,
                        related_agent_id: member.identity().to_owned(),
                        related_task_id: message.related_task_id.clone(),
                        role: if member.identity() == requester { "assistant" } else { "agent" }.into(),
                        ..Default::default()
                    });
                }
            }
        }
        deliveries
    }
}

fn managed_file(root: &std::path::Path, path: &std::path::Path) -> Option<Value> {
    if !path.starts_with(root) || path.components().any(|p| matches!(p, std::path::Component::ParentDir)) { return None; }
    let size = match path.canonicalize() {
        Ok(resolved) => {
            if !resolved.starts_with(root.canonicalize().ok()?) { return None; }
            let metadata = fs::metadata(resolved).ok()?;
            if !metadata.is_file() { return None; }
            metadata.len()
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
        Err(_) => return None,
    };
    let stored_name = path.file_name()?.to_string_lossy();
    let name = stored_name.split_once('-').filter(|(index, _)| index.parse::<usize>().is_ok())
        .map_or(stored_name.as_ref(), |(_, name)| name);
    Some(json!({"id":path.to_string_lossy(),"name":name,"kind":file_kind(path),"size":size,"path":path}))
}

fn picker_parts<'a>(root: &std::path::Path, rest: &'a str) -> Option<(&'a str, &'a str)> {
    let first = rest.split_once('`')?;
    if !first.1.contains('`') {
        return Some(first);
    }
    // A filename or the caption itself may contain backticks.
    for (i, _) in rest.match_indices('`') {
        let path = std::path::Path::new(&rest[..i]);
        if managed_file(root, path).is_some() && path.is_file() {
            return Some((&rest[..i], &rest[i + 1..]));
        }
    }
    Some(first)
}

// Older composers inserted picker lines into editable text. Typing immediately
// after a paste put the caption on the same line as the closing backtick.
// Keep validated paths at the end for the engine and chat_text projection.
pub(crate) fn chat_attachments(root: &std::path::Path, text: &str) -> (String, Value) {
    let root = root.join("attachments");
    let mut body = Vec::new();
    let mut files = Vec::new();
    let mut lines = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("- `")
            && files.len() < 10
            && let Some((path, caption)) = picker_parts(&root, rest)
            && let Some(file) = managed_file(&root, std::path::Path::new(path))
        {
            files.push(file);
            lines.push(format!("- `{path}`"));
            if !caption.is_empty() {
                body.push(caption);
            }
        } else {
            body.push(line);
        }
    }
    let message = if files.is_empty() {
        text.to_owned()
    } else {
        let caption = body.join("\n");
        let caption = caption.trim_end();
        if !caption.is_empty() {
            lines.insert(0, format!("{caption}\n"));
        }
        lines.join("\n")
    };
    (message, json!({"files":files,"caption":"附件"}))
}

pub(crate) fn restore_legacy_attachments(root: &std::path::Path, workspace: &mut Workspace) {
    for member in workspace.members.values_mut() {
        for message in &mut member.messages {
            if message.role != "user" || !message.text.contains("- `") {
                continue;
            }
            let (text, data) = chat_attachments(root, &message.text);
            let Some(files) = data["files"].as_array().filter(|f| !f.is_empty()) else {
                continue;
            };
            if let [group] = message.content.as_mut_slice() {
                if group.kind != "files" || group.version != 1 {
                    continue;
                }
                let Ok(old) = serde_json::from_str::<Value>(&group.data) else { continue };
                let Some(previous) = old["files"].as_array() else { continue };
                if !previous.iter().all(|p| files.iter().any(|f| f["path"] == p["path"])) {
                    continue;
                }
                if previous.len() < files.len() {
                    group.data = data.to_string();
                }
                message.text = text;
            } else if message.content.is_empty() {
                message.text = text;
                message.content.push(Presentation {
                    id: format!("attachments:{}", message.id),
                    kind: "files".into(),
                    version: 1,
                    agent_id: member.id.clone(),
                    data: data.to_string(),
                    ..Default::default()
                });
            }
        }
    }
}

impl App {
    pub(crate) fn attachment_data(&self, text: &str) -> Value {
        chat_attachments(&self.root, text).1
    }

    pub(crate) fn append_presentation(
        &self,
        aid: &str,
        mut content: Presentation,
        caption: String,
    ) -> Result<Value, String> {
        self.edit(|w| {
            let member = w.member_mut(aid)?;
            let owner = member.identity().to_owned();
            content.agent_id = owner.clone();
            content.session = member.running_engine().1.to_owned();
            let active = member.queue.iter().find(|q| q.status == "sending");
            let reply_to = active
                .and_then(|q| member.messages.iter().find(|m| m.id == q.id))
                .map(|m| m.reply_to.clone())
                .unwrap_or_default();
            let task = active
                .and_then(|q| q.assignment.clone())
                .unwrap_or_default();
            let message_id = id();
            let message = Message {
                id: message_id.clone(),
                role: "assistant".into(),
                text: caption,
                content: vec![content.clone()],
                status: "sent".into(),
                at: now(),
                reply_to,
                related_task_id: task,
                ..Default::default()
            };
            // Publish only the explicit file delivery, never the task prompt or transcript.
            // Self-delegations already reach the owner's library via delegated_files.
            if owner != aid && w.tasks.iter().any(|t| {
                t.id == aid && t.id == message.related_task_id && t.requester_id != owner
            }) {
                let mut delivery = message.clone();
                delivery.reply_to.clear();
                w.member_mut(&owner)?.messages.push(delivery);
            }
            w.member_mut(aid)?.messages.push(message);
            Ok(json!({"messageId":message_id,"presentationId":content.id}))
        })
    }
    pub(crate) fn present_files(&self, aid: &str, args: &Value) -> Result<Value, String> {
        let input: FilesInput = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
        if input.files.is_empty() || input.files.len() > 10 || input.caption.len() > 4000 {
            return Err("请选择 1–10 个文件，说明不超过 4000 字节".into());
        }
        let workspace = self.db.lock().unwrap().state.view(aid)?.settings.workspace;
        let canonical_root = fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone());
        let canonical_workspace = fs::canonicalize(&workspace).ok();
        let pid = id();
        let dir = self.root.join("presentations").join(&pid);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let result = (|| {
            let mut files = Vec::new();
            for entry in input.files {
                let source = PathBuf::from(&entry.path);
                let source = if source.is_absolute() {
                    source
                } else {
                    PathBuf::from(&workspace).join(source)
                };
                let mut from_attachment = false;
                if let Ok(canonical_source) = fs::canonicalize(&source) {
                    if let Ok(rel) = canonical_source.strip_prefix(&canonical_root) {
                        let first = rel.components().next().and_then(|c| c.as_os_str().to_str());
                        from_attachment = first == Some("attachments");
                        let inside_workspace = canonical_workspace
                            .as_ref()
                            .is_some_and(|ws| canonical_source.starts_with(ws));
                        if !inside_workspace
                            && matches!(
                                first,
                                Some("agents" | "presentations" | "endpoint.json" | "daemon.lock" | "daemon.log")
                            )
                            || first.is_some_and(|n| n.starts_with("personal.sqlite"))
                        {
                            return Err("不能展示工作空间内部状态文件".into());
                        }
                    }
                }
                let mut file = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NONBLOCK)
                    .open(&source)
                    .map_err(|e| format!("{}: {e}", source.display()))?;
                let meta = file.metadata().map_err(|e| e.to_string())?;
                if !meta.is_file() || meta.len() > 100 * 1024 * 1024 {
                    return Err("仅支持不超过 100 MB 的普通本地文件".into());
                }
                let name = source
                    .file_name()
                    .ok_or("文件没有名称")?
                    .to_string_lossy()
                    .into_owned();
                let fid = id();
                let path = dir.join(format!("{fid}-{name}"));
                let mut target = File::create(&path).map_err(|e| e.to_string())?;
                let size = std::io::copy(
                    &mut std::io::Read::by_ref(&mut file).take(100 * 1024 * 1024 + 1),
                    &mut target,
                )
                .map_err(|e| e.to_string())?;
                if size > 100 * 1024 * 1024 {
                    return Err("文件过大".into());
                }
                target.sync_all().map_err(|e| e.to_string())?;
                let kind = file_kind(&source);
                // The presentation copy has a new path. Retain the input origin across restarts.
                let mut item = json!({"id":fid,"name":name,"path":path,"kind":kind,"size":size});
                if from_attachment {
                    item["origin"] = json!("attachment");
                }
                files.push(item);
            }
            let content = Presentation {
                id: pid,
                kind: "files".into(),
                version: 1,
                data: json!({"files":files,"caption":input.caption}).to_string(),
                ..Default::default()
            };
            File::open(&dir)
                .and_then(|f| f.sync_all())
                .map_err(|e| e.to_string())?;
            self.append_presentation(aid, content, input.caption)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(dir);
        }
        result
    }
}
