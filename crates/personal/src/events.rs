use super::*;
use crate::model::{Permission, Workspace};
use serde_json::{Value, json};
use std::path::Path;

const MAX_EVENT_LOG: usize = 200;
const DEFAULT_MAX_CHAIN_DEPTH: u8 = 4;
const HARD_MAX_CHAIN_DEPTH: u8 = 8;

#[derive(Clone, Serialize, Deserialize)]
pub struct EventRule {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub creator_id: String,
    pub event_type: String,
    #[serde(default)]
    pub source_agent_id: String,
    pub target_agent_id: String,
    #[serde(default = "default_action")]
    pub action: String,
    pub prompt_template: String,
    #[serde(default)]
    pub task_title: String,
    #[serde(default)]
    pub permission_cap: Permission,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub cooldown_secs: u64,
    #[serde(default = "default_chain_depth")]
    pub max_chain_depth: u8,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub last_triggered_at: String,
    #[serde(default)]
    pub trigger_count: u64,
}

fn default_action() -> String {
    "message".into()
}
fn default_true() -> bool {
    true
}
fn default_chain_depth() -> u8 {
    DEFAULT_MAX_CHAIN_DEPTH
}

#[derive(Clone, Serialize, Deserialize)]
pub struct EventRecord {
    pub id: String,
    pub event_type: String,
    #[serde(default)]
    pub source_agent_id: String,
    #[serde(default)]
    pub dedup_key: String,
    #[serde(default)]
    pub chain_depth: u8,
    #[serde(default)]
    pub payload: Value,
    pub at: String,
    #[serde(default)]
    pub triggered_rules: Vec<String>,
    #[serde(default)]
    pub skipped_rules: Vec<String>,
}

// Approval events can reach unrelated agents via templates or the shared event log.
// Keep routing metadata only, including when loading records from earlier versions.
pub(crate) fn restrict_approval_payload(event_type: &str, payload: &mut Value) {
    if !matches!(event_type, "approval_pending" | "approval_answered") {
        return;
    }
    if let Some(fields) = payload.as_object_mut() {
        fields.retain(|key, _| {
            matches!(key.as_str(), "approval_id" | "method" | "category" | "answered_by")
        });
    } else {
        *payload = Value::Null;
    }
}

fn parse_ts(s: &str) -> Option<u64> {
    s.trim().parse::<u64>().ok()
}

fn render_template(
    template: &str,
    event_type: &str,
    source_name: &str,
    task_id: &str,
    payload: &Value,
) -> String {
    let payload_str = match payload {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => serde_json::to_string(other).unwrap_or_default(),
    };
    template
        .replace("{{event_type}}", event_type)
        .replace("{{source_agent}}", source_name)
        .replace("{{task_id}}", task_id)
        .replace("{{payload}}", &payload_str)
}

impl Workspace {
    fn event_caller_permission(&self, caller: &str) -> Result<Permission, String> {
        let m = self.member(caller)?;
        let owner_perm = self
            .members
            .get(m.identity())
            .map(|o| o.permission)
            .unwrap_or(m.permission);
        let eff = m.effective_permission.unwrap_or(m.permission);
        Ok(eff.min(m.permission).min(owner_perm))
    }

    fn event_resolve_main_agent(&self, raw: &str) -> Result<String, String> {
        if let Some(m) = self.members.get(raw)
            && m.owner_id.is_empty()
        {
            return Ok(m.id.clone());
        }
        let matches: Vec<&str> = self
            .members
            .values()
            .filter(|m| m.owner_id.is_empty() && m.settings.name == raw)
            .map(|m| m.id.as_str())
            .collect();
        match matches.as_slice() {
            [only] => Ok((*only).to_owned()),
            [] => Err(format!("找不到主 Agent「{raw}」")),
            _ => Err(format!("存在多个名为「{raw}」的 Agent，请改用 agent_id")),
        }
    }

    pub(crate) fn active_event_chain_depth(&self, caller: &str) -> u8 {
        self.members
            .get(caller)
            .and_then(|m| m.queue.iter().find(|q| q.status == "sending"))
            .map(|q| q.event_chain_depth)
            .unwrap_or(0)
    }

    pub fn create_event_rule(
        &mut self,
        caller: &str,
        args: &Value,
        user: bool,
    ) -> Result<Value, String> {
        let caller_perm = if user {
            Permission::Full
        } else {
            self.event_caller_permission(caller)?
        };

        let event_type = args
            .get("event_type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请提供要订阅的事件类型 event_type")?
            .to_owned();
        let target_raw = args
            .get("target_id")
            .or_else(|| args.get("target_agent_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请提供被触发的目标 Agent（target_id）")?;
        let target_agent_id = self.event_resolve_main_agent(target_raw)?;

        let source_agent_id = match args
            .get("source_agent_id")
            .or_else(|| args.get("source_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => self.event_resolve_main_agent(raw)?,
            None => String::new(),
        };

        let prompt_template = args
            .get("prompt_template")
            .or_else(|| args.get("prompt"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请提供事件触发时发送给目标 Agent 的指令模板 prompt_template")?
            .to_owned();

        let action = args
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("message")
            .to_ascii_lowercase();
        if !matches!(action.as_str(), "message" | "task") {
            return Err(format!("不支持的触发动作：{action}（仅支持 message / task）"));
        }

        let target_perm = self.member(&target_agent_id)?.permission;
        let requested_perm = match args
            .get("permission")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => Permission::parse(raw)?,
            None => caller_perm.min(target_perm),
        };
        let permission_cap = requested_perm.min(caller_perm).min(target_perm);

        let cooldown_secs = args
            .get("cooldown_secs")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let max_chain_depth = args
            .get("max_chain_depth")
            .and_then(Value::as_u64)
            .map(|v| (v as u8).clamp(1, HARD_MAX_CHAIN_DEPTH))
            .unwrap_or(DEFAULT_MAX_CHAIN_DEPTH);

        let name = args
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_owned();
        let task_title = args
            .get("task_title")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_owned();
        let creator_id = if user {
            self.main.clone()
        } else {
            self.member(caller)?.identity().to_owned()
        };

        let rule = EventRule {
            id: id(),
            name: if name.is_empty() {
                format!("{event_type} -> {}", self.member(&target_agent_id)?.settings.name)
            } else {
                name
            },
            creator_id,
            event_type,
            source_agent_id,
            target_agent_id,
            action,
            prompt_template,
            task_title,
            permission_cap,
            enabled: true,
            cooldown_secs,
            max_chain_depth,
            created_at: now(),
            last_triggered_at: String::new(),
            trigger_count: 0,
        };
        let out = json!(rule);
        self.event_rules.push(rule);
        Ok(out)
    }

    pub fn list_event_rules(&self, args: &Value) -> Result<Value, String> {
        let event_filter = args
            .get("event_type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let target_filter = match args
            .get("target_id")
            .or_else(|| args.get("target_agent_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => Some(self.event_resolve_main_agent(raw)?),
            None => None,
        };
        let enabled_only = args
            .get("enabled_only")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let rules: Vec<&EventRule> = self
            .event_rules
            .iter()
            .filter(|r| {
                if let Some(ev) = event_filter
                    && r.event_type != ev
                {
                    return false;
                }
                if let Some(ref tid) = target_filter
                    && r.target_agent_id != *tid
                {
                    return false;
                }
                if enabled_only && !r.enabled {
                    return false;
                }
                true
            })
            .collect();
        Ok(json!({
            "rules": rules,
            "count": rules.len(),
            "recent_events": self.event_log.iter().rev().take(20).collect::<Vec<_>>(),
        }))
    }

    pub fn update_event_rule(
        &mut self,
        caller: &str,
        args: &Value,
        user: bool,
    ) -> Result<Value, String> {
        let _ = (caller, user);
        let rule_id = args
            .get("id")
            .or_else(|| args.get("rule_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请提供事件规则 ID")?;
        let idx = self
            .event_rules
            .iter()
            .position(|r| r.id == rule_id)
            .ok_or("找不到对应的事件规则")?;

        if !user {
            let caller_id = self.member(caller)?.identity();
            let r = &self.event_rules[idx];
            if r.creator_id != caller_id && r.target_agent_id != caller_id {
                return Err("只有规则创建方、目标 Agent 或用户才能修改该事件规则".into());
            }
        }

        if args.get("delete").and_then(Value::as_bool).unwrap_or(false) {
            let removed = self.event_rules.remove(idx);
            return Ok(json!({ "deleted": true, "id": removed.id }));
        }

        let r = &mut self.event_rules[idx];
        if let Some(en) = args.get("enabled").and_then(Value::as_bool) {
            r.enabled = en;
        }
        if let Some(pt) = args
            .get("prompt_template")
            .or_else(|| args.get("prompt"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            r.prompt_template = pt.to_owned();
        }
        if let Some(cd) = args.get("cooldown_secs").and_then(Value::as_u64) {
            r.cooldown_secs = cd;
        }
        Ok(json!(r))
    }

    pub fn emit_event(
        &mut self,
        root: &Path,
        caller: &str,
        args: &Value,
        user: bool,
    ) -> Result<Value, String> {
        let event_type = args
            .get("event_type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("请提供事件类型 event_type")?
            .to_owned();
        if !user
            && matches!(
                event_type.as_str(),
                "task_completed"
                    | "task_review"
                    | "task_failed"
                    | "task_cancelled"
                    | "approval_pending"
                    | "approval_answered"
            )
        {
            return Err("不能通过自定义事件伪造内置生命周期事件".into());
        }
        let payload = args.get("payload").cloned().unwrap_or(Value::Null);
        let dedup_key = args
            .get("dedup_key")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_owned();
        let task_id = args
            .get("task_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_owned();
        let source_agent_id = if user {
            self.main.clone()
        } else {
            self.member(caller)?.identity().to_owned()
        };
        let depth = if user {
            0
        } else {
            self.active_event_chain_depth(caller)
        };
        Ok(self.dispatch_event_internal(
            Some(root),
            &event_type,
            &source_agent_id,
            &task_id,
            payload,
            &dedup_key,
            depth,
        ))
    }

    /// Internal event dispatcher used by both `event_emit` and built-in lifecycle hooks
    /// (`task_completed`, `task_review`, `task_failed`, `task_cancelled`, `approval_pending`, `approval_answered`).
    #[allow(clippy::too_many_arguments)]
    pub fn dispatch_event_internal(
        &mut self,
        root: Option<&Path>,
        event_type: &str,
        source_agent_id: &str,
        task_id: &str,
        mut payload: Value,
        dedup_key: &str,
        caller_chain_depth: u8,
    ) -> Value {
        if !dedup_key.is_empty()
            && let Some(existing) = self.event_log.iter().find(|e| e.dedup_key == dedup_key)
        {
            return json!({
                "event_id": existing.id,
                "event_type": event_type,
                "deduplicated": true,
                "triggered": [],
                "skipped": [],
            });
        }

        restrict_approval_payload(event_type, &mut payload);
        let now_str = now();
        let now_num = parse_ts(&now_str).unwrap_or(0);
        let source_name = self
            .members
            .get(source_agent_id)
            .map(|m| m.settings.name.clone())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| source_agent_id.to_owned());

        let next_depth = caller_chain_depth.saturating_add(1);
        let matching_indices: Vec<usize> = self
            .event_rules
            .iter()
            .enumerate()
            .filter(|(_, r)| {
                r.enabled
                    && (r.event_type == "*" || r.event_type == event_type)
                    && (r.source_agent_id.is_empty() || r.source_agent_id == source_agent_id)
            })
            .map(|(i, _)| i)
            .collect();

        let mut triggered_rules = Vec::new();
        let mut skipped_rules = Vec::new();

        for idx in matching_indices {
            let rule = self.event_rules[idx].clone();
            if next_depth > rule.max_chain_depth.min(HARD_MAX_CHAIN_DEPTH) {
                skipped_rules.push(format!("{}:chain_depth_exceeded", rule.id));
                continue;
            }
            if caller_chain_depth >= 1 && rule.target_agent_id == source_agent_id {
                skipped_rules.push(format!("{}:self_cycle_blocked", rule.id));
                continue;
            }
            if rule.cooldown_secs > 0
                && let Some(last) = parse_ts(&rule.last_triggered_at)
                && now_num.saturating_sub(last) < rule.cooldown_secs
            {
                skipped_rules.push(format!("{}:cooldown", rule.id));
                continue;
            }
            let Some(target_perm) = self.members.get(&rule.target_agent_id).map(|m| m.permission) else {
                skipped_rules.push(format!("{}:target_missing", rule.id));
                continue;
            };
            let creator_perm = if rule.creator_id == "user" {
                Permission::Full
            } else {
                match self.members.get(&rule.creator_id).map(|m| m.permission) {
                    Some(p) => p,
                    None => {
                        skipped_rules.push(format!("{}:creator_revoked", rule.id));
                        continue;
                    }
                }
            };
            let effective_cap = rule.permission_cap.min(creator_perm).min(target_perm);
            let rendered = render_template(
                &rule.prompt_template,
                event_type,
                &source_name,
                task_id,
                &payload,
            );
            let header = format!(
                "[来源：事件触发 · {event_type} · 规则「{}」· 触发方：{source_name} · 链深度：{next_depth}]",
                rule.name
            );
            let body = format!("{header}\n{rendered}");

            let dispatched = if rule.action == "task" {
                let fallback_root = self
                    .members
                    .get(&self.main)
                    .and_then(|m| Path::new(&m.settings.workspace).parent().map(std::path::PathBuf::from))
                    .unwrap_or_else(|| std::path::PathBuf::from("."));
                let root_path = root.unwrap_or(fallback_root.as_path());
                let title = if rule.task_title.is_empty() {
                    format!("事件处理：{event_type}")
                } else {
                    rule.task_title.clone()
                };
                match self.assign(
                    &rule.creator_id,
                    &json!({
                        "target_id": rule.target_agent_id,
                        "title": title,
                        "goal": body,
                        "permission": effective_cap.label(),
                    }),
                    false,
                    true,
                    root_path,
                ) {
                    Ok(created) => {
                        if let Some(tid) = created.get("id").and_then(Value::as_str) {
                            if let Some(t) = self.tasks.iter_mut().find(|t| t.id == tid) {
                                t.event_chain_depth = next_depth as u32;
                            }
                            if let Some(tm) = self.members.get_mut(tid)
                                && let Some(q) = tm.queue.last_mut()
                            {
                                q.event_chain_depth = next_depth;
                            }
                        }
                        true
                    }
                    Err(e) => {
                        skipped_rules.push(format!("{}:task_error:{e}", rule.id));
                        false
                    }
                }
            } else {
                self.enqueue_event_message(
                    &rule.target_agent_id,
                    source_agent_id,
                    task_id,
                    body,
                    effective_cap,
                    next_depth,
                )
            };

            if dispatched {
                let r = &mut self.event_rules[idx];
                r.last_triggered_at = now_str.clone();
                r.trigger_count += 1;
                triggered_rules.push(rule.id);
            }
        }

        let eid = id();
        let rec = EventRecord {
            id: eid.clone(),
            event_type: event_type.to_owned(),
            source_agent_id: source_agent_id.to_owned(),
            dedup_key: dedup_key.to_owned(),
            chain_depth: caller_chain_depth,
            payload,
            at: now_str,
            triggered_rules: triggered_rules.clone(),
            skipped_rules: skipped_rules.clone(),
        };
        self.event_log.push(rec);
        if self.event_log.len() > MAX_EVENT_LOG {
            let excess = self.event_log.len() - MAX_EVENT_LOG;
            self.event_log.drain(0..excess);
        }

        json!({
            "event_id": eid,
            "event_type": event_type,
            "deduplicated": false,
            "triggered": triggered_rules,
            "skipped": skipped_rules,
        })
    }

    fn enqueue_event_message(
        &mut self,
        target_agent_id: &str,
        source_agent_id: &str,
        task_id: &str,
        body: String,
        permission_cap: Permission,
        chain_depth: u8,
    ) -> bool {
        let Ok(m) = self.member_mut(target_agent_id) else {
            return false;
        };
        let mid = id();
        m.enqueue(mid, body, String::new(), "agent", String::new(), None);
        if let Some(last_msg) = m.messages.last_mut() {
            last_msg.related_agent_id = source_agent_id.to_owned();
            last_msg.related_task_id = task_id.to_owned();
        }
        if let Some(last_q) = m.queue.last_mut() {
            last_q.permission_cap = Some(permission_cap);
            last_q.event_chain_depth = chain_depth;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Workspace;
    use serde_json::json;

    #[test]
    fn approval_events_keep_private_content_out_of_templates_and_history() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let owner = w.main.clone();
        w.member_mut(&owner).unwrap().settings.kernel = "pi".into();
        let target = w.create(&owner, &json!({"name":"监听方"})).unwrap()["id"]
            .as_str().unwrap().to_owned();
        w.create_event_rule(&owner, &json!({
            "event_type":"*", "target_id":target, "prompt_template":"{{payload}}"
        }), true).unwrap();
        let question = w.task_ask(&owner, &json!({
            "sensitive":true, "question":"private-question", "options":["private-option"]
        })).unwrap();
        let id = &question["approval_id"];
        w.answer_approval(&owner, &json!({"id":id,"answer":"private-answer"}), true).unwrap();
        let queue = &w.members[&target].queue;
        assert_eq!(queue.len(), 2);
        for input in queue {
            assert!(input.text.contains(id.as_str().unwrap()));
            assert!(!input.text.contains("private-"));
        }
        assert!(!w.list_event_rules(&json!({})).unwrap().to_string().contains("private-"));
        w.event_log[0].payload["question"] = json!("private-legacy");
        w.event_log[1].payload["answer"] = json!("private-legacy");
        w.recover();
        assert_eq!(w.event_log[0].payload["approval_id"], *id);
        assert!(!serde_json::to_string(&w.event_log).unwrap().contains("private-"));
    }

    #[test]
    fn event_rule_triggers_target_deduplicates_and_breaks_cycles() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        w.member_mut(&star).unwrap().settings.name = "小星".into();
        w.member_mut(&star).unwrap().settings.kernel = "pi".into();
        w.member_mut(&star).unwrap().permission = Permission::Full;

        let mush = w.create(&star, &json!({"name": "墨鱼"})).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        w.member_mut(&mush).unwrap().settings.kernel = "pi".into();
        w.member_mut(&mush).unwrap().permission = Permission::Auto;

        // Rule: build.passed -> trigger 墨鱼 with permission clamped to Auto
        let rule = w
            .create_event_rule(
                &star,
                &json!({
                    "name": "构建通过自动验收",
                    "event_type": "build.passed",
                    "target_id": "墨鱼",
                    "prompt_template": "收到 {{source_agent}} 的 {{event_type}}：{{payload}}",
                    "max_chain_depth": 2,
                }),
                false,
            )
            .unwrap();
        let rid = rule["id"].as_str().unwrap().to_owned();
        assert_eq!(rule["permission_cap"], "auto");

        // Emit with dedup_key -> triggers once
        let first = w
            .emit_event(
                dir.path(),
                &star,
                &json!({
                    "event_type": "build.passed",
                    "dedup_key": "build-42",
                    "payload": "commit abc123",
                }),
                false,
            )
            .unwrap();
        assert_eq!(first["deduplicated"], false);
        assert_eq!(first["triggered"], json!([rid]));
        let mush_q = &w.member(&mush).unwrap().queue;
        assert_eq!(mush_q.len(), 1);
        assert!(mush_q[0].text.contains("commit abc123"));
        assert_eq!(mush_q[0].permission_cap, Some(Permission::Auto));
        assert_eq!(mush_q[0].event_chain_depth, 1);

        // Duplicate emit with same dedup_key -> deduplicated
        let dup = w
            .emit_event(
                dir.path(),
                &star,
                &json!({
                    "event_type": "build.passed",
                    "dedup_key": "build-42",
                    "payload": "commit abc123",
                }),
                false,
            )
            .unwrap();
        assert_eq!(dup["deduplicated"], true);
        assert_eq!(w.member(&mush).unwrap().queue.len(), 1);

        // Cycle breaker: simulate mush running at chain depth 2 emitting build.passed
        w.member_mut(&mush).unwrap().queue[0].status = "sending".into();
        w.member_mut(&mush).unwrap().queue[0].event_chain_depth = 2;
        let blocked = w
            .emit_event(
                dir.path(),
                &mush,
                &json!({"event_type": "build.passed", "payload": "loop"}),
                false,
            )
            .unwrap();
        assert_eq!(blocked["triggered"], json!([]));
        assert!(
            blocked["skipped"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s.as_str().unwrap_or("").contains("chain_depth_exceeded"))
        );
    }

    #[test]
    fn event_rules_and_dedup_history_survive_serialization_and_recovery() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        w.member_mut(&star).unwrap().settings.name = "小星".into();
        w.member_mut(&star).unwrap().settings.kernel = "pi".into();
        w.member_mut(&star).unwrap().permission = Permission::Full;
        let mush = w.create(&star, &json!({"name": "墨鱼"})).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        w.member_mut(&mush).unwrap().settings.kernel = "pi".into();

        // Agent callers cannot spoof reserved built-in lifecycle events via event_emit.
        assert!(w
            .emit_event(
                dir.path(),
                &star,
                &json!({"event_type": "task_completed", "dedup_key": "spoof", "task_id": "t-1"}),
                false,
            )
            .is_err());

        w.create_event_rule(
            &star,
            &json!({
                "event_type": "release.published",
                "target_id": "墨鱼",
                "prompt_template": "发布 {{task_id}} 已完成，请复核",
            }),
            false,
        )
        .unwrap();
        w.emit_event(
            dir.path(),
            &star,
            &json!({"event_type": "release.published", "dedup_key": "t-1-done", "task_id": "t-1"}),
            false,
        )
        .unwrap();

        // Simulate daemon restart via JSON roundtrip + recover()
        let serialized = serde_json::to_string(&w).unwrap();
        let mut restored: Workspace = serde_json::from_str(&serialized).unwrap();
        restored.recover();

        assert_eq!(restored.event_rules.len(), 1);
        assert_eq!(restored.event_rules[0].trigger_count, 1);
        let retry = restored
            .emit_event(
                dir.path(),
                &star,
                &json!({"event_type": "release.published", "dedup_key": "t-1-done", "task_id": "t-1"}),
                false,
            )
            .unwrap();
        assert_eq!(retry["deduplicated"], true);
    }
}
