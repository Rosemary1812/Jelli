use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use std::path::{Path, PathBuf};

const MAX_INLINE_IMAGE_BYTES: u64 = 5 * 1024 * 1024;
const MAX_INLINE_TEXT_BYTES: u64 = 64 * 1024;
const MAX_FORWARD_FILE_BYTES: u64 = 100 * 1024 * 1024;

pub fn mime_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "heic" => "image/heic",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "json" => "application/json",
        "txt" | "md" | "log" | "rs" | "ts" | "tsx" | "js" | "mjs" | "py" | "toml" | "yaml"
        | "yml" | "css" | "html" | "xml" | "csv" => "text/plain",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

fn kind_for(path: &Path) -> &'static str {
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

fn is_internal_state_file(root: &Path, path: &Path, workspace_dir: Option<&Path>) -> bool {
    let Ok(canonical_root) = fs::canonicalize(root) else {
        return false;
    };
    let Ok(canonical_path) = fs::canonicalize(path) else {
        return false;
    };
    let Ok(rel) = canonical_path.strip_prefix(&canonical_root) else {
        return false;
    };
    let first = rel.components().next().and_then(|c| c.as_os_str().to_str());
    let inside_workspace = workspace_dir
        .and_then(|w| fs::canonicalize(w).ok())
        .is_some_and(|ws| canonical_path.starts_with(ws));
    if first == Some("telegram.dpapi") || first.is_some_and(jelli::is_database_file) {
        return true;
    }
    !inside_workspace
        && matches!(
            first,
            Some("agents" | "endpoint.json" | "daemon.lock" | "daemon.log")
        )
}

#[derive(Clone)]
struct StoredAttachment {
    id: String,
    name: String,
    kind: String,
    size: u64,
    path: PathBuf,
    message_id: String,
    message_at: String,
    message_text: String,
    agent_id: String,
    agent_name: String,
    session_id: String,
    task_id: String,
}

impl Workspace {
    fn collect_attachments(
        &self,
        agent_filter: Option<&str>,
        session_filter: Option<&str>,
        task_filter: Option<&str>,
    ) -> Vec<StoredAttachment> {
        let session_task = session_filter
            .and_then(|sf| self.tasks.iter().find(|t| t.id == sf));
        if let (Some(st), Some(tf)) = (session_task, task_filter)
            && st.id != tf
        {
            return Vec::new();
        }
        let session_task_exec = session_task.map(|t| self.executor(t).to_owned());
        let mut out = Vec::new();
        for member in self.members.values() {
            let owner_id = member.identity();
            if let Some(af) = agent_filter
                && owner_id != af
            {
                continue;
            }
            if let Some(sf) = session_filter
                && member.session != sf
                && member.id != sf
                && session_task_exec.as_deref() != Some(member.id.as_str())
            {
                continue;
            }
            let effective_task_filter = task_filter.or_else(|| {
                session_task
                    .filter(|t| member.id != t.id)
                    .map(|t| t.id.as_str())
            });
            let owner_name = self
                .members
                .get(owner_id)
                .map(|m| m.settings.name.clone())
                .unwrap_or_default();
            for msg in member.messages.iter() {
                // A cross-agent file delivery also appears in the owner's conversation.
                // Prefer the task's original record for workspace and task searches.
                if member.owner_id.is_empty() && session_filter.is_none()
                    && !msg.content.is_empty()
                    && self.members.get(&msg.related_task_id).is_some_and(|task| {
                        task.owner_id == member.id && task.messages.iter().any(|m| m.id == msg.id)
                    })
                {
                    continue;
                }
                if let Some(tf) = effective_task_filter
                    && member.id != tf
                    && msg.related_task_id != tf
                {
                    continue;
                }
                if msg.content.is_empty() {
                    continue;
                }
                let preview = if msg.role == "user" { model::chat_text(msg) } else { &msg.text };
                for group in &msg.content {
                    if group.kind != "files" {
                        continue;
                    }
                    let Ok(data) = serde_json::from_str::<Value>(&group.data) else {
                        continue;
                    };
                    let Some(files) = data["files"].as_array() else {
                        continue;
                    };
                    for f in files {
                        let path_str = f["path"].as_str().unwrap_or_default();
                        if path_str.is_empty() {
                            continue;
                        }
                        let path = PathBuf::from(path_str);
                        let fid = f["id"].as_str().unwrap_or(path_str).to_owned();
                        let name = f["name"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                            .unwrap_or_else(|| {
                                path.file_name()
                                    .map(|n| n.to_string_lossy().into_owned())
                                    .unwrap_or_else(|| "attachment".into())
                            });
                        let kind = f["kind"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| kind_for(&path))
                            .to_owned();
                        let size = f["size"]
                            .as_u64()
                            .unwrap_or_else(|| fs::metadata(&path).map(|m| m.len()).unwrap_or(0));
                        let task_id = if !member.owner_id.is_empty() {
                            member.id.clone()
                        } else {
                            msg.related_task_id.clone()
                        };
                        let att_session_id = if member.owner_id.is_empty() && !task_id.is_empty() {
                            task_id.clone()
                        } else {
                            member.session.clone()
                        };
                        out.push(StoredAttachment {
                            id: fid,
                            name,
                            kind,
                            size,
                            path,
                            message_id: msg.id.clone(),
                            message_at: msg.at.clone(),
                            message_text: preview.to_owned(),
                            agent_id: owner_id.to_owned(),
                            agent_name: owner_name.clone(),
                            session_id: att_session_id,
                            task_id,
                        });
                    }
                }
            }
        }
        out.sort_by(|a, b| a.message_at.cmp(&b.message_at));
        out
    }

    pub fn attachment_list(&self, args: &Value) -> Result<Value, String> {
        let agent_raw = text(args, "agent_id");
        let agent_filter = if agent_raw.is_empty() {
            None
        } else {
            Some(
                self.resolve_agent_filter(&agent_raw)
                    .ok_or_else(|| format!("未找到 Agent：{agent_raw}"))?,
            )
        };
        let session_raw = text(args, "session_id");
        let task_raw = text(args, "task_id");
        let kind_filter = text(args, "kind").to_lowercase();
        let query = text(args, "query").trim().to_lowercase();
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(20)
            .clamp(1, 100) as usize;

        let all = self.collect_attachments(
            agent_filter.as_deref(),
            if session_raw.is_empty() {
                None
            } else {
                Some(session_raw.as_str())
            },
            if task_raw.is_empty() {
                None
            } else {
                Some(task_raw.as_str())
            },
        );

        let filtered: Vec<_> = all
            .into_iter()
            .filter(|a| kind_filter.is_empty() || kind_filter == "all" || a.kind == kind_filter)
            .filter(|a| {
                query.is_empty()
                    || a.name.to_lowercase().contains(&query)
                    || a.message_text.to_lowercase().contains(&query)
            })
            .collect();

        let total = filtered.len();
        let start = total.saturating_sub(limit);
        let items: Vec<Value> = filtered[start..]
            .iter()
            .map(|a| {
                let exists = a.path.is_file();
                let preview: String = a.message_text.chars().take(120).collect();
                json!({
                    "id": a.id,
                    "name": a.name,
                    "kind": a.kind,
                    "mime_type": mime_type_for(&a.path),
                    "size": a.size,
                    "exists": exists,
                    "message_id": a.message_id,
                    "message_at": a.message_at,
                    "message_preview": preview,
                    "agent_id": a.agent_id,
                    "agent_name": a.agent_name,
                    "session_id": a.session_id,
                    "task_id": a.task_id,
                })
            })
            .collect();

        Ok(json!({
            "total": total,
            "attachments": items,
        }))
    }

    pub(super) fn profile_image_source(&self, root: &Path, caller: &str, args: &Value) -> Result<PathBuf, String> {
        let workspace = PathBuf::from(&self.member(caller)?.running_engine().0.workspace);
        let path = if args.get("avatar_attachment_id").is_some() {
            let id = required(args, "avatar_attachment_id")?;
            self.collect_attachments(None, None, None)
                .into_iter().rev().find(|a| a.id == id)
                .ok_or_else(|| format!("未找到聊天附件：{id}"))?.path
                .canonicalize().map_err(|e| format!("无法访问头像附件：{e}"))?
        } else {
            let file = required(args, "avatar_path")?;
            if workspace.as_os_str().is_empty() {
                return Err("调用方未设置工作区，请使用聊天附件".into());
            }
            let workspace = workspace.canonicalize().map_err(|e| format!("无法访问工作区：{e}"))?;
            let path = workspace.join(file).canonicalize().map_err(|e| format!("无法访问头像文件：{e}"))?;
            if !path.starts_with(&workspace) {
                return Err("无权使用工作区外的文件，请使用当前工作区内的图片或聊天附件".into());
            }
            path
        };
        if is_internal_state_file(root, &path, Some(&workspace)) || !path.is_file() {
            return Err("不能使用内部状态文件或非常规文件作为头像".into());
        }
        Ok(path)
    }

    pub fn attachment_read(&self, root: &Path, args: &Value) -> Result<Value, String> {
        let attachment_id = required(args, "attachment_id")?;
        let include_image = args
            .get("include_image_data")
            .and_then(Value::as_bool)
            .unwrap_or(true);

        let found = self
            .collect_attachments(None, None, None)
            .into_iter()
            .rev()
            .find(|a| a.id == attachment_id || a.path.to_string_lossy() == attachment_id)
            .ok_or_else(|| format!("未找到附件：{attachment_id}"))?;

        if is_internal_state_file(root, &found.path, None) {
            return Err("不能读取工作空间内部状态文件".into());
        }

        let mime = mime_type_for(&found.path);
        if !found.path.is_file() {
            return Ok(json!({
                "id": found.id,
                "name": found.name,
                "kind": found.kind,
                "mime_type": mime,
                "size": found.size,
                "path": found.path,
                "exists": false,
                "message_id": found.message_id,
                "message_at": found.message_at,
                "agent_id": found.agent_id,
                "agent_name": found.agent_name,
                "session_id": found.session_id,
                "error": "原文件已不存在或已被移动",
            }));
        }

        let meta = fs::metadata(&found.path).map_err(|e| e.to_string())?;
        let size = meta.len();
        let mut out = json!({
            "id": found.id,
            "name": found.name,
            "kind": found.kind,
            "mime_type": mime,
            "size": size,
            "path": found.path,
            "exists": true,
            "message_id": found.message_id,
            "message_at": found.message_at,
            "agent_id": found.agent_id,
            "agent_name": found.agent_name,
            "session_id": found.session_id,
        });

        if found.kind == "image" && include_image {
            if size <= MAX_INLINE_IMAGE_BYTES {
                let bytes = fs::read(&found.path).map_err(|e| e.to_string())?;
                out["_mcp_image"] = json!({
                    "mimeType": mime,
                    "data": BASE64.encode(bytes),
                });
            } else {
                out["visual_note"] = json!("图片超过 5 MB，未内联视觉数据，请直接按 path 读取");
            }
        } else if mime == "text/plain" || mime == "application/json" {
            if size <= MAX_INLINE_TEXT_BYTES
                && let Ok(text_content) = fs::read_to_string(&found.path)
            {
                out["text_preview"] = json!(text_content);
            }
        }

        Ok(out)
    }

    pub fn resolve_forwarded_attachments(
        &self,
        root: &Path,
        sender_aid: &str,
        raw_ids: &[String],
    ) -> Result<Vec<Value>, String> {
        if raw_ids.is_empty() {
            return Ok(Vec::new());
        }
        const MAX_FORWARD_ATTACHMENTS: usize = 10;
        let non_empty: Vec<&str> = raw_ids
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if non_empty.len() > MAX_FORWARD_ATTACHMENTS {
            return Err(format!(
                "单次最多转发 {MAX_FORWARD_ATTACHMENTS} 个附件，当前传入 {} 个，请分批发送",
                non_empty.len()
            ));
        }

        let sender_ws = self
            .members
            .get(sender_aid)
            .map(|m| PathBuf::from(&m.running_engine().0.workspace))
            .filter(|p| !p.as_os_str().is_empty());
        let sender_ws_canon = sender_ws
            .as_deref()
            .and_then(|p| fs::canonicalize(p).ok());
        let managed_dir = root.join("attachments");
        let managed_canon = fs::canonicalize(&managed_dir).ok();
        let known = self.collect_attachments(None, None, None);
        // Validate every attachment before staging any copies on disk
        let mut pending: Vec<(String, String, String, u64, PathBuf, bool)> = Vec::new();

        for trimmed in non_empty {
            let (fid, name, kind, path) = if let Some(found) = known
                .iter()
                .rev()
                .find(|a| a.id == trimmed || a.path.to_string_lossy() == trimmed)
            {
                (
                    found.id.clone(),
                    found.name.clone(),
                    found.kind.clone(),
                    found.path.clone(),
                )
            } else {
                let candidate = PathBuf::from(trimmed);
                let candidate = if candidate.is_absolute() {
                    candidate
                } else if let Some(ref ws) = sender_ws {
                    ws.join(candidate)
                } else {
                    return Err(format!("未找到附件或文件：{trimmed}"));
                };
                if is_internal_state_file(root, &candidate, sender_ws.as_deref()) {
                    return Err("不能转发工作空间内部状态文件".into());
                }
                if !candidate.is_file() {
                    return Err(format!("附件文件不存在：{trimmed}"));
                }
                let canon = fs::canonicalize(&candidate)
                    .map_err(|_| format!("无法访问附件文件：{trimmed}"))?;
                let in_sender_ws = sender_ws_canon
                    .as_deref()
                    .is_some_and(|ws| canon.starts_with(ws));
                let in_managed = managed_canon
                    .as_deref()
                    .is_some_and(|dir| canon.starts_with(dir));
                if !in_sender_ws && !in_managed {
                    return Err("只能转发已有聊天附件或当前工作区目录内的文件".into());
                }
                let fname = candidate
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "attachment".into());
                (
                    id(),
                    fname,
                    kind_for(&candidate).to_owned(),
                    canon,
                )
            };

            if is_internal_state_file(root, &path, sender_ws.as_deref()) {
                return Err("不能转发工作空间内部状态文件".into());
            }
            let meta = fs::metadata(&path)
                .map_err(|_| format!("原附件已不存在或无法读取：{name}"))?;
            if !meta.is_file() || meta.len() > MAX_FORWARD_FILE_BYTES {
                return Err(format!("仅支持转发不超过 100 MB 的普通文件：{name}"));
            }
            let path_canon = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            let already_managed = managed_canon
                .as_deref()
                .is_some_and(|dir| path_canon.starts_with(dir));
            pending.push((fid, name, kind, meta.len(), path, already_managed));
        }

        let mut resolved = Vec::with_capacity(pending.len());
        let mut created_files: Vec<PathBuf> = Vec::new();
        for (fid, name, kind, size, path, already_managed) in pending {
            let staged_path = if already_managed {
                path
            } else {
                if let Err(e) = fs::create_dir_all(&managed_dir) {
                    for f in &created_files {
                        let _ = fs::remove_file(f);
                    }
                    return Err(format!("无法创建附件目录：{e}"));
                }
                let ext = Path::new(&name)
                    .extension()
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.is_empty() && s.len() <= 16 && s.chars().all(|c| c.is_ascii_alphanumeric()))
                    .map(|s| format!(".{s}"))
                    .unwrap_or_default();
                let stem_raw = Path::new(&name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("attachment");
                let stem: String = stem_raw
                    .chars()
                    .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') { c } else { '_' })
                    .take(160)
                    .collect();
                let safe_name = format!("{}{}", if stem.is_empty() { "attachment" } else { &stem }, ext);
                // Always allocate a unique staging filename so a rollback never deletes an earlier archive
                let dest = managed_dir.join(format!("{}-{safe_name}", id()));
                if let Err(e) = fs::copy(&path, &dest) {
                    for f in &created_files {
                        let _ = fs::remove_file(f);
                    }
                    return Err(format!("无法归档转发附件 {name}：{e}"));
                }
                #[cfg(unix)]
                let _ = fs::set_permissions(&dest, fs::Permissions::from_mode(0o600));
                created_files.push(dest.clone());
                dest
            };
            resolved.push(json!({
                "id": fid,
                "name": name,
                "kind": kind,
                "size": size,
                "path": staged_path,
            }));
        }
        Ok(resolved)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_reads_visual_image_and_rejects_internal_sqlite() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        w.member_mut(&star).unwrap().settings.name = "小星".into();
        w.member_mut(&star).unwrap().settings.kernel = "pi".into();
        let mush = text(
            &w.create(&star, &json!({"name": "Mushroom", "kernel": "codex"}))
                .unwrap(),
            "id",
        );

        let att_dir = dir.path().join("attachments");
        fs::create_dir_all(&att_dir).unwrap();
        let png_path = att_dir.join("0-bug.png");
        // Minimal 1x1 PNG header bytes
        fs::write(&png_path, [137u8, 80, 78, 71, 13, 10, 26, 10]).unwrap();

        let presentation = Presentation {
            id: "pres-1".into(),
            kind: "files".into(),
            version: 1,
            agent_id: mush.clone(),
            session: w.member(&mush).unwrap().session.clone(),
            data: json!({
                "files": [{
                    "id": "att-bug-png",
                    "name": "bug.png",
                    "kind": "image",
                    "size": 8,
                    "path": png_path,
                }],
                "caption": "附件"
            })
            .to_string(),
        };
        w.member_mut(&mush).unwrap().messages.push(Message {
            id: "m-img".into(),
            role: "user".into(),
            text: "昨天发给你的报错截图".into(),
            status: "sent".into(),
            at: "1700000001".into(),
            content: vec![presentation],
            ..Default::default()
        });

        let listed = w
            .attachment_list(&json!({"agent_id": "Mushroom", "kind": "image"}))
            .unwrap();
        assert_eq!(listed["total"], 1);
        assert_eq!(listed["attachments"][0]["id"], "att-bug-png");
        assert_eq!(listed["attachments"][0]["exists"], true);

        let read = w
            .attachment_read(dir.path(), &json!({"attachment_id": "att-bug-png"}))
            .unwrap();
        assert_eq!(read["mime_type"], "image/png");
        assert_eq!(read["_mcp_image"]["mimeType"], "image/png");
        assert!(!read["_mcp_image"]["data"].as_str().unwrap().is_empty());

        // Attachment-only cross-agent forwarding preserves Presentation files on target
        let fwd = w
            .agent_message(
                dir.path(),
                &star,
                &json!({"target_id": "Mushroom", "attachments": ["att-bug-png"]}),
            )
            .unwrap();
        assert_eq!(fwd["forwarded_attachments"], 1);
        let forwarded_msg = w.member(&mush).unwrap().messages.last().unwrap();
        assert_eq!(forwarded_msg.content.len(), 1);
        assert_eq!(forwarded_msg.content[0].kind, "files");

        // Internal sqlite state is rejected for forwarding
        for name in ["jelli.sqlite", "jelli.sqlite-wal", "personal.sqlite", "personal.sqlite-shm"] {
            let sqlite_path = dir.path().join(name);
            fs::write(&sqlite_path, "db").unwrap();
            let err = w
                .resolve_forwarded_attachments(
                    dir.path(),
                    &star,
                    &[sqlite_path.to_string_lossy().into_owned()],
                )
                .unwrap_err();
            assert!(err.contains("内部状态文件"), "{err}");
        }

        // Outside-workspace path is rejected
        let outside = tempfile::tempdir().unwrap();
        let secret_file = outside.path().join("secret.txt");
        fs::write(&secret_file, "top-secret").unwrap();
        let err_out = w
            .resolve_forwarded_attachments(
                dir.path(),
                &star,
                &[secret_file.to_string_lossy().into_owned()],
            )
            .unwrap_err();
        assert!(err_out.contains("工作区"), "{err_out}");

        // More than 10 attachments returns explicit error instead of silent truncation
        let eleven: Vec<String> = (0..11).map(|_| "att-bug-png".to_string()).collect();
        let err_limit = w
            .resolve_forwarded_attachments(dir.path(), &star, &eleven)
            .unwrap_err();
        assert!(err_limit.contains("10"), "{err_limit}");

        // Workspace file forwarded by path is staged into root/attachments for desktop access
        let ws_dir = dir.path().join("star-ws");
        fs::create_dir_all(&ws_dir).unwrap();
        w.member_mut(&star).unwrap().settings.workspace = ws_dir.to_string_lossy().into_owned();
        let ws_file = ws_dir.join("notes.txt");
        fs::write(&ws_file, "hello").unwrap();
        let staged = w
            .resolve_forwarded_attachments(
                dir.path(),
                &star,
                &[ws_file.to_string_lossy().into_owned()],
            )
            .unwrap();
        assert_eq!(staged.len(), 1);
        let staged_path = PathBuf::from(staged[0]["path"].as_str().unwrap());
        assert!(staged_path.starts_with(dir.path().join("attachments")));
        assert!(staged_path.is_file());
    }
}
