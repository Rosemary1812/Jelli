mod file;
use super::*;
use std::path::Path;

const DOCUMENT_LIMIT: usize = 64 * 1024;
const OVERSIZED: &str = "文档超过 64 KiB，本轮已省略。请在本机缩短原文件后重试。";

/// Documents belong to an Agent identity, never to a model session or kernel.
pub struct Documents {
    pub profile: String,
    pub memory: String,
    pub memory_revision: Option<String>,
}

/// Pure read-only extraction of (duty, bio) from PROFILE.md and settings without touching disk state.
pub fn profile_summary(root: &Path, member: &Member) -> (String, String) {
    let fallback_duty = member.settings.duty.trim().to_owned();
    let mut duty = String::new();
    let mut bio = String::new();
    let profile_path = root.join("agents").join(&member.id).join("PROFILE.md");
    let Ok(raw) = file::read(&profile_path) else {
        return (fallback_duty, bio);
    };
    let Some(content) = raw.content else {
        return (fallback_duty, bio);
    };
    let mut in_name_block = false;
    let mut section = "";
    let mut fallback_lines = Vec::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed == "<!-- jelli-name:start -->" || trimmed == "<!-- tidepool-name:start -->" {
            in_name_block = true;
            continue;
        }
        if trimmed == "<!-- jelli-name:end -->" || trimmed == "<!-- tidepool-name:end -->" {
            in_name_block = false;
            continue;
        }
        if in_name_block || trimmed.is_empty() {
            continue;
        }
        if let Some(heading) = trimmed.strip_prefix('#') {
            let h = heading.trim_start_matches('#').trim();
            section = if h.contains("职责") || h.eq_ignore_ascii_case("duty") || h.eq_ignore_ascii_case("role") {
                "duty"
            } else if h.contains("简介") || h.eq_ignore_ascii_case("bio") || h.eq_ignore_ascii_case("summary") {
                "bio"
            } else {
                ""
            };
            continue;
        }
        let plain = trimmed.strip_prefix("- ").unwrap_or(trimmed).trim();
        if let Some(rest) = plain.strip_prefix("职责：").or_else(|| plain.strip_prefix("职责:")) {
            if duty.is_empty() {
                duty = rest.trim().chars().take(160).collect();
            }
            continue;
        }
        if let Some(rest) = plain.strip_prefix("简介：").or_else(|| plain.strip_prefix("简介:")) {
            if bio.is_empty() {
                bio = rest.trim().chars().take(240).collect();
            }
            continue;
        }
        match section {
            "duty" if duty.is_empty() => duty = plain.chars().take(160).collect(),
            "bio" if bio.is_empty() => bio = plain.chars().take(240).collect(),
            _ => {
                if plain != member.settings.name {
                    fallback_lines.push(plain.to_owned());
                }
            }
        }
    }
    if bio.is_empty() && !fallback_lines.is_empty() {
        bio = fallback_lines.join(" ").chars().take(240).collect();
    }
    if duty.is_empty() && !fallback_lines.is_empty() {
        duty = fallback_lines[0].chars().take(160).collect();
    }
    if duty.is_empty() {
        duty = fallback_duty;
    }
    (duty, bio)
}

/// Update structured identity sections in PROFILE.md while preserving MEMORY.md and existing prose.
pub fn update_profile(
    root: &Path,
    member: &Member,
    bio: Option<&str>,
    duty: Option<&str>,
    preferences: Option<&str>,
) -> Result<(), String> {
    write_profile(root, member, None, bio, duty, preferences)
}

// Match only top-level document sections, never examples inside fenced blocks.
fn section(doc: &str, heading: &str) -> Option<std::ops::Range<usize>> {
    let mut start = None;
    let mut pos = 0;
    let mut fence = None;
    for line in doc.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if let Some((ch, len)) = fence {
            let n = trimmed.chars().take_while(|&c| c == ch).count();
            if n >= len && trimmed[n..].trim().is_empty() { fence = None; }
        } else if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let ch = trimmed.chars().next().unwrap();
            fence = Some((ch, trimmed.chars().take_while(|&c| c == ch).count()));
        } else if line.starts_with("# ") || line.starts_with("## ") {
            if let Some(start) = start { return Some(start..pos); }
            if line.trim_end().strip_prefix("## ") == Some(heading) { start = Some(pos + line.len()); }
        }
        pos += line.len();
    }
    start.map(|s| s..doc.len())
}

fn open_profile(root: &Path, member: &Member) -> Result<(std::path::PathBuf, file::Snapshot), String> {
    let dir = root.join("agents").join(&member.id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    let profile = dir.join("PROFILE.md");
    let marker = dir.join(".profile-initialized");
    if !profile.exists() {
        initialize(
            &profile,
            &format!(
                "# Agent 身份\n\n<!-- jelli-name:start -->\n{}\n<!-- jelli-name:end -->\n",
                member.settings.name
            ),
        )?;
        let _ = initialize(&marker, "1\n");
    }
    let current = file::read(&profile)?;
    Ok((profile, current))
}

pub fn read_profile(root: &Path, member: &Member) -> Result<Value, String> {
    let (_, current) = open_profile(root, member)?;
    let mut text = current.content.ok_or(OVERSIZED)?;
    sync_name(&mut text, &member.settings.name);
    let field = |h| section(&text, h).map(|r| text[r].trim());
    Ok(json!({"document": text, "revision": current.version, "bio": field("简介").unwrap_or(""),
        "duty": field("职责").unwrap_or(&member.settings.duty), "preferences": field("偏好").unwrap_or("")}))
}

pub fn write_profile(root: &Path, member: &Member, revision: Option<&str>, bio: Option<&str>, duty: Option<&str>, preferences: Option<&str>) -> Result<(), String> {
    let (profile, current) = open_profile(root, member)?;
    if revision.is_some_and(|r| r != current.version) { return Err("档案已更改，请重新打开后再编辑".into()); }
    let mut text = match &current.content {
        Some(c) => c.clone(),
        None => {
            return Err("PROFILE.md 超过 64 KiB 上限，为防止丢失内容无法自动改写，请直接编辑该文件".into());
        }
    };
    sync_name(&mut text, &member.settings.name);
    fn upsert_section(doc: &mut String, heading: &str, body: &str) {
        let clean = body.trim();
        if let Some(range) = section(doc, heading) {
            let prefix = if doc[..range.start].ends_with('\n') { "" } else { "\n" };
            doc.replace_range(range, &format!("{prefix}{clean}\n"));
        } else {
            if !doc.ends_with('\n') {
                doc.push('\n');
            }
            doc.push_str(&format!("\n## {heading}\n{clean}\n"));
        }
    }
    if let Some(b) = bio {
        upsert_section(&mut text, "简介", b);
    }
    if let Some(d) = duty {
        upsert_section(&mut text, "职责", d);
    }
    if let Some(p) = preferences {
        upsert_section(&mut text, "偏好", p);
    }
    if text.len() > DOCUMENT_LIMIT { return Err("档案不能超过 64 KiB".into()); }
    file::replace(&profile, &current, &text)?;
    Ok(())
}

pub fn load(root: &Path, member: &Member) -> Result<Documents, String> {
    let dir = root.join("agents").join(&member.id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    let profile = dir.join("PROFILE.md");
    let memory = dir.join("MEMORY.md");
    let marker = dir.join(".initialized");
    if !marker.exists() {
        let mut content = String::from("# 记忆\n");
        for item in &member.memories {
            content.push_str(&format!("\n- {}\n", item.text.replace('\n', " ")));
        }
        initialize(&memory, &content)?;
        initialize(&marker, "1\n")?;
    } else {
        initialize(&memory, "# 记忆\n")?;
    }
    let profile_marker = dir.join(".profile-initialized");
    if !profile_marker.exists() {
        initialize(
            &profile,
            &format!(
                "# Agent 身份\n\n<!-- jelli-name:start -->\n{}\n<!-- jelli-name:end -->\n",
                member.settings.name
            ),
        )?;
        initialize(&profile_marker, "1\n")?;
    }
    let original_profile = file::read(&profile)?;
    let mut profile_content = original_profile
        .content
        .clone()
        .unwrap_or_else(|| OVERSIZED.into());
    if let Some(original) = &original_profile.content {
        sync_name(&mut profile_content, &member.settings.name);
        // An intermediate draft appended the old settings duty. Remove only an append
        // proved by that draft's marker and its exact pre-edit copy. User prose stays intact.
        let imported = dir.join(".legacy-duty-imported");
        if imported.is_file() {
            let suffix = format!("\n{}\n", member.settings.duty.trim());
            if let Some(prior) = original.strip_suffix(&suffix) {
                for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
                    let entry = entry.map_err(|e| e.to_string())?;
                    if entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with(".PROFILE.md.previous-")
                        && file::read(&entry.path())?.content.as_deref() == Some(prior)
                        && profile_content.ends_with(&suffix)
                    {
                        profile_content.truncate(profile_content.len() - suffix.len());
                        break;
                    }
                }
            }
        }
        if original != &profile_content {
            file::replace(&profile, &original_profile, &profile_content)?;
        }
        if imported.exists() {
            fs::rename(&imported, dir.join(".legacy-duty-reviewed")).map_err(|e| e.to_string())?;
        }
    }
    let memory_content = file::read(&memory)?;
    let generation = dir.join(".memory-generation");
    if !generation.exists() {
        initialize(&generation, &id())?;
    }
    let epoch = fs::read_to_string(&generation).map_err(|e| e.to_string())?;
    Ok(Documents {
        profile: profile_content,
        memory_revision: memory_content
            .content
            .as_ref()
            .map(|_| format!("{epoch}:{}", memory_content.version)),
        memory: memory_content.content.unwrap_or_else(|| OVERSIZED.into()),
    })
}

// Compatibility for old snapshot/list clients. SQLite contributes imported IDs only;
// a removed Markdown entry can never return through its archived text or source quote.
pub fn legacy_view(root: &Path, id: &str, memories: Vec<Memory>) -> Result<Vec<Memory>, String> {
    let dir = root.join("agents").join(id);
    let memory = dir.join("MEMORY.md");
    if !memory.exists() {
        return Ok(if dir.join(".initialized").exists() {
            vec![]
        } else {
            memories
        });
    }
    let mut ids = HashMap::new();
    for item in memories.iter().rev() {
        ids.entry(item.text.replace('\n', " "))
            .or_insert_with(Vec::new)
            .push(&item.id);
    }
    let file = file::read(&memory)?;
    let mut rows = Vec::new();
    let content = file.content.ok_or_else(|| OVERSIZED.to_string())?;
    for (index, line) in content.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let text = line.strip_prefix("- ").unwrap_or(line);
        let id = ids
            .get_mut(text)
            .and_then(Vec::pop)
            .cloned()
            .unwrap_or_else(|| format!("markdown-line-{}", index + 1));
        rows.push(Memory {
            id,
            text: text.into(),
            source: String::new(),
        });
    }
    Ok(rows)
}

pub fn update_memory(
    root: &Path,
    member: &Member,
    revision: &str,
    content: &str,
) -> Result<(), String> {
    if content.len() > DOCUMENT_LIMIT {
        return Err("记忆文档不能超过 64 KiB".into());
    }
    let dir = root.join("agents").join(&member.id);
    let generation = dir.join(".memory-generation");
    let epoch = fs::read_to_string(&generation).map_err(|_| "请先用 memory_read 获取记忆版本")?;
    let memory = dir.join("MEMORY.md");
    let before = file::read(&memory)?;
    if before.content.is_none() {
        return Err(OVERSIZED.into());
    }
    if revision != format!("{epoch}:{}", before.version) {
        return Err("记忆版本已经改变，请调用 memory_read 后重新修改".into());
    }
    // Invalidate the old request durably before exchanging data. A failed operation or crash
    // may require a fresh read, but can never make a pre-forgetting request current again.
    let tmp = dir.join(format!(".generation-{}.tmp", id()));
    file::write_new(&tmp, &id()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &generation).map_err(|e| e.to_string())?;
    file::sync_parent(&generation).map_err(|e| e.to_string())?;
    file::replace(&memory, &before, content)
}

fn initialize(path: &Path, content: &str) -> Result<(), String> {
    if path.exists() {
        return Ok(());
    }
    let tmp = path.with_file_name(format!(".initial-{}.tmp", id()));
    let result = (|| {
        file::write_new(&tmp, content).map_err(|e| e.to_string())?;
        match fs::hard_link(&tmp, path) {
            Ok(()) => file::sync_parent(path).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    })();
    let _ = fs::remove_file(tmp);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_profile_preserves_other_sections_and_rejects_stale_drafts() {
        let root = std::env::temp_dir().join(id());
        let member = Member::new(Settings { name: "Mira".into(), duty: "notes".into(), ..Settings::default() });
        let first = read_profile(&root, &member).unwrap();
        assert_eq!(first["duty"], "notes");
        let dir = root.join("agents").join(&member.id);
        assert!(!dir.join("MEMORY.md").exists());
        fs::write(dir.join("MEMORY.md"), "private memory").unwrap();
        let prefix = "自写前言\n```md\n## 简介\n举例\n```\n";
        let suffix = "## 补充资料\n保留两个段落。\n\n第二段。\n";
        fs::write(dir.join("PROFILE.md"), format!("{prefix}## 简介\n第一行\n第二行\n{suffix}")).unwrap();
        let current = read_profile(&root, &member).unwrap();
        assert_eq!(current["bio"], "第一行\n第二行");
        assert!(!current.to_string().contains("private memory"));
        let rev = current["revision"].as_str();
        write_profile(&root, &member, rev, Some("新版"), None, Some("先讨论")).unwrap();
        assert!(write_profile(&root, &member, rev, Some("旧草稿"), None, None).is_err());
        let updated = read_profile(&root, &member).unwrap();
        assert_eq!(updated["bio"], "新版");
        assert_eq!(updated["preferences"], "先讨论");
        let doc = updated["document"].as_str().unwrap();
        assert!(doc.starts_with(prefix) && doc.contains(suffix));
        assert_eq!(fs::read_to_string(dir.join("MEMORY.md")).unwrap(), "private memory");
        let other = Member::new(Settings::default());
        assert_eq!(read_profile(&root, &other).unwrap()["bio"], "");
        assert!(write_profile(&root, &other, updated["revision"].as_str(), Some("错位"), None, None).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn repair_proven_duty_append_without_removing_user_authored_text() {
        let root = std::env::temp_dir().join(id());
        let member = Member::new(Settings {
            name: "摄影助手".into(),
            duty: "负责摄影".into(),
            ..Settings::default()
        });
        let original = load(&root, &member).unwrap().profile;
        let directory = root.join("agents").join(&member.id);
        let profile = directory.join("PROFILE.md");
        let with_duty = format!("{original}\n负责摄影\n");
        file::replace(&profile, &file::read(&profile).unwrap(), &with_duty).unwrap();
        initialize(&directory.join(".legacy-duty-imported"), "1\n").unwrap();
        assert_eq!(load(&root, &member).unwrap().profile, original);
        // The same words written independently by the user have no migration evidence.
        fs::write(&profile, "我负责摄影，而且爱海洋。\n").unwrap();
        assert!(load(&root, &member).unwrap().profile.contains("负责摄影"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_replayed_add_cannot_revive_a_forgotten_fact() {
        let root = std::env::temp_dir().join(id());
        let member = Member::new(Settings::default());
        let initial = load(&root, &member).unwrap();
        let revision = initial.memory_revision.unwrap();
        update_memory(&root, &member, &revision, "fact").unwrap();
        let added = load(&root, &member).unwrap().memory_revision.unwrap();
        update_memory(&root, &member, &added, &initial.memory).unwrap();
        assert!(update_memory(&root, &member, &revision, "fact").is_err());
        let restored = load(&root, &member).unwrap();
        assert_eq!(restored.memory, initial.memory);
        assert_ne!(restored.memory_revision.unwrap(), revision);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn oversized_files_are_preserved_and_do_not_block_a_turn() {
        let root = std::env::temp_dir().join(format!("jelli-documents-{}", id()));
        let member = Member::new(Settings::default());
        let original = load(&root, &member).unwrap().memory_revision.unwrap();
        let limit = "x".repeat(DOCUMENT_LIMIT);
        update_memory(&root, &member, &original, &limit).unwrap();
        assert!(update_memory(&root, &member, &limit, &(limit.clone() + "x")).is_err());
        let dir = root.join("agents").join(&member.id);
        let large = "x".repeat(1024 * 1024);
        for file in ["PROFILE.md", "MEMORY.md"] {
            fs::write(dir.join(file), &large).unwrap();
        }
        let docs = load(&root, &member).unwrap();
        assert_eq!(docs.profile, OVERSIZED);
        assert_eq!(docs.memory, OVERSIZED);
        assert!(update_memory(&root, &member, &docs.memory, "new").is_err());
        for file in ["PROFILE.md", "MEMORY.md"] {
            assert_eq!(fs::read_to_string(dir.join(file)).unwrap(), large);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn documents_follow_identity_and_import_existing_memories_once() {
        let root = std::env::temp_dir().join(format!("jelli-documents-{}", id()));
        let mut member = Member::new(Settings {
            name: "小满".into(),
            ..Default::default()
        });
        member.memories.push(Memory {
            id: "old".into(),
            text: "喜欢中文".into(),
            source: "喜欢中文".into(),
        });
        let first = load(&root, &member).unwrap();
        assert!(first.profile.contains("小满"));
        assert!(first.memory.contains("喜欢中文"));
        let file = root.join("agents").join(&member.id).join("MEMORY.md");
        fs::write(&file, "# 记忆\n\n- 已修改\n").unwrap();
        member.settings.kernel = "claude".into();
        member.session = id();
        assert!(load(&root, &member).unwrap().memory.contains("已修改"));
        assert!(!load(&root, &member).unwrap().memory.contains("喜欢中文"));
        let current = load(&root, &member).unwrap().memory_revision.unwrap();
        update_memory(&root, &member, &current, "# 记忆\n\n- 新偏好\n").unwrap();
        assert!(update_memory(&root, &member, &current, "过时的更改").is_err());
        assert!(load(&root, &member).unwrap().memory.contains("新偏好"));
        let profile = root.join("agents").join(&member.id).join("PROFILE.md");
        let original_profile = fs::read_to_string(&profile).unwrap();
        fs::write(&profile, format!("{original_profile}\n自定义身份描述\n")).unwrap();
        member.settings.name = "阿青".into();
        let updated_role = load(&root, &member).unwrap().profile;
        assert!(updated_role.contains("阿青"));
        assert!(!updated_role.contains("小满"));
        assert!(updated_role.contains("自定义身份描述"));
        let other = Member::new(Settings::default());
        assert!(!load(&root, &other).unwrap().memory.contains("已修改"));
        fs::remove_file(&file).unwrap();
        assert_eq!(load(&root, &member).unwrap().memory, "# 记忆\n");
        fs::remove_dir_all(root).unwrap();
    }
}

fn sync_name(text: &mut String, name: &str) {
    for prefix in ["jelli", "tidepool"] {
        let start = format!("<!-- {prefix}-name:start -->\n");
        let end = format!("\n<!-- {prefix}-name:end -->");
        if let Some(begin) = text.find(&start).map(|n| n + start.len())
            && let Some(len) = text[begin..].find(&end)
        {
            text.replace_range(begin..begin + len, name);
            return;
        }
    }
}
