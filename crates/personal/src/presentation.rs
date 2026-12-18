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

fn attachment_data(root: &std::path::Path, text: &str) -> Value {
    let root = root.join("attachments");
    let files: Vec<Value> = text.lines().filter_map(|line| {
        let path = PathBuf::from(line.strip_prefix("- `")?.strip_suffix('`')?);
        if !path.starts_with(&root) || path.components().any(|p| matches!(p, std::path::Component::ParentDir)) { return None; }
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
        Some(json!({"id":path.to_string_lossy(),"name":name,"kind":file_kind(&path),"size":size,"path":path}))
    }).take(10).collect();
    json!({"files":files,"caption":"附件"})
}

pub(crate) fn restore_legacy_attachments(root: &std::path::Path, workspace: &mut Workspace) {
    for member in workspace.members.values_mut() {
        for message in &mut member.messages {
            if message.role != "user" || !message.content.is_empty() {
                continue;
            }
            let Some((_, picker_list)) = message.text.split_once("请让执行助手读取这些附件：\n")
            else {
                continue;
            };
            let data = attachment_data(root, picker_list);
            if data["files"]
                .as_array()
                .is_some_and(|files| !files.is_empty())
            {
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
        attachment_data(&self.root, text)
    }

    pub(crate) fn append_presentation(
        &self,
        aid: &str,
        mut content: Presentation,
        fallback_text: String,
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
                text: fallback_text,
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
                if let Ok(canonical_source) = fs::canonicalize(&source) {
                    if let Ok(rel) = canonical_source.strip_prefix(&canonical_root) {
                        let first = rel.components().next().and_then(|c| c.as_os_str().to_str());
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
                files.push(json!({"id":fid,"name":name,"path":path,"kind":kind,"size":size}));
            }
            let fallback = if input.caption.is_empty() {
                format!("展示了 {} 个文件", files.len())
            } else {
                input.caption.clone()
            };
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
            self.append_presentation(aid, content, fallback)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(dir);
        }
        result
    }
}
