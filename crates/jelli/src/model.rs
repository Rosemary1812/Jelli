use super::*;
use std::collections::BTreeMap;

mod development;
mod handoff;

// Old workspaces stored execution details as prose alongside card metadata.
// Project them without mutating the persisted evidence or matching user prose.
pub fn chat_text(m: &Message) -> &str {
    if (m.role == "agent" && !m.agent_prose) || (m.role == "user" && m.id.starts_with("ui-event-")) {
        return "";
    }
    if m.role == "user" && !m.content.is_empty() {
        // Strip only picker lists backed by the stored attachments, never ordinary prose.
        let mut text = m.text.as_str();
        for group in m.content.iter().filter(|g| g.kind == "files" && g.version == 1) {
            let Ok(data) = serde_json::from_str::<Value>(&group.data) else { continue };
            let Some(files) = data["files"].as_array() else { continue };
            for file in files.iter().rev() {
                let Some(path) = file["path"].as_str() else { continue };
                if let Some(prefix) = text.strip_suffix(&format!("- `{path}`"))
                    && (prefix.is_empty() || prefix.ends_with('\n'))
                {
                    text = prefix.trim_end();
                    text = text.strip_suffix("请让执行助手读取这些附件：").unwrap_or(text).trim_end();
                }
            }
        }
        return text;
    }
    if m.role == "assistant" && !m.text.is_empty() {
        for group in m.content.iter().filter(|g| g.kind == "files" && g.version == 1) {
            if let Ok(data) = serde_json::from_str::<Value>(&group.data)
                && data["caption"] == ""
                && data["files"].is_array()
            {
                return "";
            }
        }
    }
    &m.text
}

pub fn chat_record(m: &Message) -> Message {
    let mut record = m.clone();
    record.text.truncate(chat_text(m).len());
    record
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SendMode {
    Steer,
    Queue,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    #[default]
    #[serde(alias = "readonly")]
    Ask,
    Auto,
    Full,
}
impl Permission {
    pub fn label(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Auto => "auto",
            Self::Full => "full",
        }
    }
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ask" => Ok(Self::Ask),
            "auto" => Ok(Self::Auto),
            "full" => Ok(Self::Full),
            other => Err(format!("未知的权限模式：{other}（仅支持 ask / auto / full）")),
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct EngineBinding {
    pub settings: Settings,
    pub session: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Input {
    // Keep the original input intact across retries, recovery and follow-up turns.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<String>,
    #[serde(default)]
    pub standalone: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub parent: String,
    #[serde(default)]
    pub require_resume: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub joined: Vec<String>,
    // Outstanding questions from older, completed turns can still be answered.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub question_ids: Vec<String>,
    pub id: String,
    pub text: String,
    pub assignment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<EngineBinding>,
    #[serde(default)]
    pub permission_cap: Option<Permission>,
    pub status: String,
    #[serde(default)]
    pub revision: u32,
    #[serde(default)]
    pub event_chain_depth: u8,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Member {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    development: Option<development::Development>,
    #[serde(skip)]
    pub recovery: Option<crate::lifecycle::Recovery>,
    #[serde(default)]
    pub mascot: String,
    #[serde(default)]
    pub avatar_id: String,
    #[serde(default)]
    pub tint: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub owner_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<crate::execution_dir::Binding>,
    #[serde(skip)]
    pub in_flight: bool,
    pub settings: Settings,
    #[serde(default)]
    pub permission: Permission,
    #[serde(skip)]
    pub effective_permission: Option<Permission>,
    #[serde(skip)]
    pub permission_detail: String,
    pub session: String,
    pub status: String,
    pub activity: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub last_active_at: String,
    pub error: String,
    pub messages: history::History,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_window: Option<history::SessionWindow>,
    #[serde(skip)]
    pub history_epoch: u32,
    // Only inputs folded into another turn need an explicit association.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub agent_turns: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub usage: BTreeMap<String, crate::local_settings::TurnUsage>,
    pub memories: Vec<Memory>,
    #[serde(default)]
    pub memory_records: Vec<Value>,
    #[serde(default)]
    pub routines: Vec<routines::ScheduledRoutine>,
    pub queue: Vec<Input>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    task_engines: BTreeMap<String, EngineBinding>,
    pub approvals: Vec<Approval>,
}

impl Member {
    pub fn clear_key_error(&mut self) {
        if self.status != "error" { return; }
        if self.error == crate::openai_key::MISSING || crate::openai_key::invalid_error(&self.error) {
            self.status = "idle".into();
            self.error.clear();
            self.activity.clear();
        }
    }

    pub fn set_appearance(&mut self, args: &Value) -> Result<(), String> {
        self.patch_appearance(Some(required(args, "mascot")?), Some(required(args, "tint")?))
    }

    pub fn patch_appearance(&mut self, mascot: Option<String>, tint: Option<String>) -> Result<(), String> {
        if mascot.as_deref().is_some_and(|m| !matches!(m, "octopus" | "moon" | "bell" | "ribbon" | "ray" | "star"))
            || tint.as_deref().is_some_and(|t| t.len() != 9 || !t.starts_with('#')
                || !t[1..].bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("无效的助手形象或颜色".into());
        }
        if let Some(mascot) = mascot {
            self.mascot = mascot;
        }
        if let Some(tint) = tint {
            self.tint = tint;
        }
        Ok(())
    }

    pub fn new(settings: Settings) -> Self {
        Self {
            id: id(),
            mascot: String::new(),
            avatar_id: String::new(),
            tint: String::new(),
            owner_id: String::new(),
            development: None,
            worktree: None,
            in_flight: false,
            settings,
            permission: Permission::Ask,
            effective_permission: None,
            permission_detail: String::new(),
            recovery: None,
            session: id(),
            status: "idle".into(),
            activity: String::new(),
            last_active_at: String::new(),
            error: String::new(),
            messages: Default::default(),
            session_window: None,
            history_epoch: 0,
            agent_turns: BTreeMap::new(),
            usage: Default::default(),
            memories: vec![],
            memory_records: vec![],
            routines: vec![],
            queue: vec![],
            task_engines: BTreeMap::new(),
            approvals: vec![],
        }
    }
    pub fn start_session(&mut self, outstanding: String) {
        // Engine switches continue the same conversation under a new session.
        let previous = std::mem::replace(&mut self.session, id());
        self.session_window = Some(history::SessionWindow::new(self.messages.len()));
        for routine in &mut self.routines {
            if routine.plan.target_id == previous {
                routine.plan.target_id.clone_from(&self.session);
            }
        }
        self.queue.retain(|q| q.status != "handoff");
        if let Some(text) = handoff::history(self, &outstanding) {
            self.queue_handoff(text);
        }
    }
    fn queue_handoff(&mut self, text: String) {
        let handoff = Input {
            handoff: None,
            standalone: false,
            require_resume: false,
            parent: String::new(),
            joined: vec![],
            question_ids: vec![],
            id: id(),
            text,
            assignment: None,
            engine: None,
            permission_cap: None,
            status: "handoff".into(),
            revision: 0,
            event_chain_depth: 0,
        };
        self.queue.insert(0, handoff);
    }
    pub fn identity(&self) -> &str {
        if self.owner_id.is_empty() { &self.id } else { &self.owner_id }
    }
    pub fn effective_last_active_at(&self) -> String {
        if !self.last_active_at.is_empty() {
            return self.last_active_at.clone();
        }
        self.messages
            .iter()
            .rev()
            .find(|m| !m.at.is_empty() && matches!(m.role.as_str(), "assistant" | "agent"))
            .or_else(|| self.messages.iter().rev().find(|m| !m.at.is_empty()))
            .map(|m| m.at.clone())
            .unwrap_or_default()
    }
    pub fn sending(&self) -> bool {
        self.queue.iter().any(|q| q.status == "sending")
    }
    pub fn setup(&self) -> &'static str {
        if !self.settings.kernel.is_empty() {
            "ready"
        } else if self.settings.name.is_empty() {
            "new"
        } else {
            "migration"
        }
    }
    pub fn require_connection(&self) -> Result<(), String> {
        if self.setup() != "ready" {
            return Err("请先为这个助手连接本地 Agent".into());
        }
        Ok(())
    }
    pub fn engine_for<'a>(&'a self, q: Option<&'a Input>) -> (&'a Settings, &'a str) {
        let bound = q.and_then(|q| q.engine.as_ref().or_else(||
            q.assignment.as_ref().and_then(|id| self.task_engines.get(id))));
        bound.map_or((&self.settings, self.session.as_str()), |b| (&b.settings, b.session.as_str()))
    }
    pub fn running_engine(&self) -> (&Settings, &str) {
        self.engine_for(self.queue.iter().find(|q| q.status == "sending"))
    }
    pub fn writes_project(&self) -> bool {
        !matches!(self.settings.kernel.as_str(), "" | "pi")
    }
    pub fn task_session(&self, task_id: &str) -> &str {
        self.task_engines.get(task_id).map_or(&self.session, |b| &b.session)
    }
    fn link(&mut self, text: String, agent: &str, task: &str) {
        self.messages.push(Message {
            id: id(),
            role: "agent".into(),
            agent_prose: !text.is_empty(),
            text,
            status: "sent".into(),
            at: now(),
            related_agent_id: agent.into(),
            related_task_id: task.into(),
            ..Default::default()
        });
    }
    // Routine inputs track execution history. Only their replies belong in chat.
    pub fn chat_messages(&self) -> impl DoubleEndedIterator<Item = &Message> {
        self.chat_messages_from(0)
    }
    pub fn chat_messages_from(&self, offset: usize) -> impl DoubleEndedIterator<Item = &Message> {
        self.messages.iter().skip(offset).filter(|m| Self::in_chat(m))
    }
    pub fn in_chat(m: &Message) -> bool {
        !m.id.starts_with("routine:") && (m.role != "user" || !m.id.starts_with("ui-event-")
            || matches!(m.status.as_str(), "paused" | "unconfirmed" | "failed" | "interrupted"))
    }
    pub fn summary(&self) -> Agent {
        let replies = || self.chat_messages().rev().filter(|m| {
            m.role == "assistant" && m.status == "sent" && !exchange::private(m)
        });
        Agent {
            error: self.error.clone(),
            mascot: self.mascot.clone(),
            avatar_id: self.avatar_id.clone(),
            tint: self.tint.clone(),
            last_incoming_id: replies().find(|m| {
                !m.id.is_empty() && (!m.content.is_empty() || !chat_text(m).trim().is_empty())
            }).map(|m| m.id.clone()).unwrap_or_default(),
            last_message: replies().map(chat_text).find(|text| !text.trim().is_empty())
                .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ")
                    .chars().take(180).collect())
                .unwrap_or_default(),
            id: self.id.clone(),
            name: self.settings.name.clone(),
            kernel: self.settings.kernel.clone(),
            duty: String::new(),
            status: self.status.clone(),
            activity: self.activity.clone(),
        }
    }
    pub fn retire_task_inputs(&mut self, tid: &str, revision: u32) {
        self.queue.retain(|q| {
            let retire = q.status == "queued" && q.assignment.as_deref() == Some(tid)
                && (q.revision == 0 || q.revision == revision);
            if retire && let Some(m) = self.messages.by_id_mut(&q.id) {
                m.status = "interrupted".into();
            }
            !retire
        });
    }
    pub fn expire_task_questions(&mut self, tid: &str, max_revision: Option<u32>) {
        for p in &mut self.approvals {
            if p.status == "pending"
                && p.method == "task_question"
                && p.task_id == tid
                && max_revision.is_none_or(|rev| p.task_revision == 0 || p.task_revision <= rev)
            {
                p.status = "expired".into();
            }
        }
    }
    // Stop and withdraw the corresponding prompts in the same durable edit.
    // The engine may take some time to acknowledge an abort.
    pub fn begin_stop(&mut self, mid: &str) {
        let Some(turn) = self.queue.iter().find(|q| q.id == mid && q.status == "sending") else {
            return;
        };
        self.status = "stopping".into();
        for p in &mut self.approvals {
            if p.status == "pending" && (p.method != "task_question"
                || turn.question_ids.contains(&p.id)
                || (turn.assignment.as_ref() == Some(&p.task_id)
                    && (p.task_revision == 0 || p.task_revision == turn.revision)))
            {
                p.status = "expired".into();
            }
        }
    }
    /// A new turn inherits permissions at admission. Follow-ups also remember
    /// the sender's current limit in case they have to run as a later turn.
    pub fn enqueue_chat(
        &mut self,
        mid: String,
        body: String,
        text: String,
        reply: String,
        mode: SendMode,
    ) {
        let active = self.queue.iter()
            .find(|q| {
                matches!(q.status.as_str(), "sending" | "queued")
                    && q.assignment.is_none()
                    && !q.id.starts_with("routine:")
                    && self.engine_for(Some(q)).1 == self.session
            })
            .filter(|q| self.exchange_sender(q).is_none())
            .map(|q| q.id.clone());
        self.enqueue(mid.clone(), body, text, "user", reply, None);
        if let Some(parent) = active {
            let input = self.queue.last_mut().unwrap();
            input.permission_cap = Some(self.permission);
            if mode == SendMode::Steer {
                input.parent = parent;
                self.delivery(&mid, "guiding");
            }
        }
    }
    pub fn enqueue(
        &mut self,
        mid: String,
        body: String,
        visible: String,
        role: &str,
        reply_to: String,
        assignment: Option<String>,
    ) {
        self.messages.push(Message {
            id: mid.clone(),
            role: role.into(),
            agent_prose: role == "agent" && !visible.is_empty(),
            text: if role == "user" && mid.starts_with("ui-event-") { String::new() } else { visible },
            reply_to,
            status: "queued".into(),
            at: now(),
            related_task_id: assignment.clone().unwrap_or_default(),
            ..Default::default()
        });
        self.queue.push(Input {
            handoff: None,
            standalone: false,
            require_resume: false,
            parent: String::new(),
            joined: vec![],
            question_ids: vec![],
            id: mid,
            text: body,
            status: "queued".into(),
            assignment,
            engine: None,
            permission_cap: None,
            revision: 0,
            event_chain_depth: 0,
        });
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Workspace {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub telegram: Option<telegram::Bridge>,
    #[serde(default)]
    pub default_agent_permission: Permission,
    #[serde(default)]
    pub channel_enabled: bool,
    #[serde(default)]
    pub telegram_enabled: bool,
    #[serde(default)]
    pub channel: channel::Channel,
    // Imported once from a legacy workspace or staged by a new request.
    // Committed receipts live only in SQLite, outside the copy on each edit.
    #[serde(default, rename = "receipts")]
    pub pending_receipts: BTreeMap<String, Value>,
    pub sequence: u32,
    // Change watermark for remote private messages. Rebuilt on startup.
    #[serde(skip)]
    pub exchange_epoch: u32,
    pub main: String,
    #[serde(default)]
    pub roster_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub local_engines: Vec<crate::local_settings::AcpProfile>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeSet::is_empty")]
    pub disabled_engines: std::collections::BTreeSet<String>,
    pub members: BTreeMap<String, Member>,
    pub tasks: Vec<Task>,
    #[serde(default, deserialize_with = "read_directory_reviews")]
    pub uncertain_dirs: BTreeMap<PathBuf, Vec<String>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub event_rules: Vec<crate::events::EventRule>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub event_log: Vec<crate::events::EventRecord>,
}
// A model is a turn option. Only changes that select another engine, account
// or project need a new session and a history handoff.
pub fn same_engine(old: &Settings, next: &Settings) -> bool {
    old.kernel == next.kernel && old.workspace == next.workspace && match old.kernel.as_str() {
        "codex" => old.codex_path == next.codex_path,
        "pi" => old.pi_path == next.pi_path && old.provider == next.provider,
        "custom" => old.acp_name == next.acp_name && old.acp_command == next.acp_command
            && old.acp_args == next.acp_args,
        _ => true,
    }
}
// Older workspaces stored only one interrupted input per directory.
fn read_directory_reviews<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<PathBuf, Vec<String>>, D::Error> {
    #[derive(serde::Deserialize)]
    #[serde(untagged)]
    enum Reviews {
        One(String),
        Many(Vec<String>),
    }
    let entries = BTreeMap::<PathBuf, Reviews>::deserialize(deserializer)?;
    Ok(entries.into_iter().map(|(dir, reviews)| {
        let ids = match reviews {
            Reviews::One(id) => vec![id],
            Reviews::Many(ids) => ids,
        };
        (dir, ids)
    }).collect())
}

impl Workspace {
    pub fn new(root: &std::path::Path) -> Self {
        let main = Member::new(Settings {
            duty: String::new(),
            workspace: root.join("workspace").to_string_lossy().into_owned(),
            pi_path: jelli::env_var("JELLI_PI").unwrap_or_else(|_| "pi".into()),
            codex_path: jelli::env_var("JELLI_CODEX").unwrap_or_else(|_| "codex".into()),
            ..Default::default()
        });
        Self {
            telegram: None,
            default_agent_permission: Permission::default(),
            channel_enabled: false,
            telegram_enabled: false,
            channel: Default::default(),
            pending_receipts: Default::default(),
            local_engines: vec![],
            disabled_engines: Default::default(),
            sequence: 0,
            exchange_epoch: 0,
            main: main.id.clone(),
            roster_id: main.id.clone(),
            members: BTreeMap::from([(main.id.clone(), main)]),
            tasks: vec![],
            uncertain_dirs: Default::default(),
            event_rules: vec![],
            event_log: vec![],
        }
    }
    pub fn pending_directory_review(&self, aid: &str) -> Option<String> {
        let a = &self.members[aid];
        let (next, _) = a.engine_for(a.queue.iter().find(|q| q.status == "queued"));
        if matches!(next.kernel.as_str(), "" | "pi") {
            return None;
        }
        let workspace = |settings: &Settings| fs::canonicalize(&settings.workspace)
            .unwrap_or_else(|_| PathBuf::from(&settings.workspace));
        let dir = workspace(next);
        let overlaps = |other: &std::path::Path| dir.starts_with(other) || other.starts_with(&dir);
        self.uncertain_dirs.iter()
            .find(|(path, _)| overlaps(path))
            .and_then(|(_, ids)| ids.first())
            .map(|held| format!("项目有待核查执行（{}），确认后才能继续", held))
    }
    pub fn outstanding(&self, aid: &str) -> String {
        handoff::tasks(self, aid)
    }
    pub fn switch_engine(&mut self, aid: &str, expected: &Settings, settings: Settings) -> Result<(), String> {
        let handoff = (!same_engine(expected, &settings)).then(|| self.outstanding(aid));
        let a = self.members.get_mut(aid).ok_or("Agent 不存在")?;
        if &a.settings != expected {
            return Err("此助手的设置已更改，请重新选择引擎".into());
        }
        if a.settings == settings {
            return Ok(());
        }
        let previous = EngineBinding { settings: a.settings.clone(), session: a.session.clone() };
        // Freeze legacy and queued work before changing the defaults for new turns.
        for task in self.tasks.iter().filter(|t| t.assignee_id == aid) {
            a.task_engines.entry(task.id.clone()).or_insert_with(|| previous.clone());
        }
        for q in &mut a.queue {
            if q.assignment.is_none() && q.status != "handoff" {
                q.engine.get_or_insert_with(|| previous.clone());
            }
        }
        // The old credential failure belongs to the previous provider. Keep
        // delivery records and queued work bound to their original session.
        if settings.kernel != expected.kernel || settings.provider != expected.provider {
            a.clear_key_error();
        }
        a.settings = settings;
        if let Some(outstanding) = handoff {
            a.start_session(outstanding);
            if !a.sending() {
                a.effective_permission = None;
                a.permission_detail.clear();
            }
        }
        Ok(())
    }
    pub fn member(&self, id: &str) -> Result<&Member, String> {
        self.members.get(id).ok_or_else(|| "Agent 不存在".into())
    }
    pub fn identity_member(&self, id: &str) -> Result<&Member, String> {
        self.member(self.member(id)?.identity())
    }
    pub fn member_mut(&mut self, id: &str) -> Result<&mut Member, String> {
        self.members
            .get_mut(id)
            .ok_or_else(|| "Agent 不存在".into())
    }
    // A background task owns its private engine member. Existing delegated tasks
    // continue to run in the assignee's conversation, including after migration.
    pub fn executor<'a>(&self, task: &'a Task) -> &'a str {
        if self.members.contains_key(&task.id) { &task.id } else { &task.assignee_id }
    }
    fn visible_task(&self, task: &Task, aid: &str) -> bool {
        if self.members[aid].owner_id.is_empty() {
            task.assignee_id == aid || task.requester_id == aid
        } else {
            task.id == aid || task.parent_id == aid
        }
    }
    pub fn can_direct(&self, task: &Task, aid: &str, user: bool) -> bool {
        let Some(caller) = self.members.get(aid) else { return false };
        if caller.owner_id.is_empty() {
            task.requester_id == aid || (user && task.assignee_id == aid)
        } else {
            task.parent_id == aid
        }
    }
    pub fn attention(&self) -> Vec<AttentionItem> {
        let titles: HashMap<_, _> = self.tasks.iter().map(|t| (&t.id, &t.title)).collect();
        let mut items = Vec::new();
        for member in self.members.values() {
            for request in member
                .approvals
                .iter()
                .filter(|a| a.status == "pending" && a.method != "task_question")
            {
                items.push(AttentionItem {
                    kind: "approval".into(),
                    agent_id: member.identity().into(),
                    id: request.id.clone(),
                    task_id: request.task_id.clone(),
                    title: titles.get(&request.task_id).map(|s| s.as_str())
                        .unwrap_or(&request.method).chars().take(96).collect(),
                });
            }
        }
        for task in self.tasks.iter().filter(|t| t.status == "unknown") {
            items.push(AttentionItem {
                kind: "task".into(),
                agent_id: task.assignee_id.clone(),
                id: task.id.clone(),
                task_id: task.id.clone(),
                title: task.title.chars().take(96).collect(),
            });
        }
        items
    }
    fn task_for_display(task: &Task, executor: &Member) -> Task {
        let mut t = task.clone();
        if executor
            .approvals
            .iter()
            .any(|p| p.task_id == t.id && p.status == "pending" && p.method != "task_question")
        {
            t.status = "approval".into();
        } else if executor.sending() && executor.queue.iter().any(|q| q.id == t.turn) {
            if executor.status == "stopping" {
                t.status = "stopping".into();
            } else if t.status == "running" && !executor.in_flight {
                t.status = "starting".into();
            }
        }
        t
    }
    pub fn task_detail(&self, aid: &str, id: &str) -> Result<crate::TaskDetail, String> {
        self.member(aid)?;
        let task = self.tasks.iter().find(|t| t.id == id && self.visible_task(t, aid))
            .ok_or("事项不存在或无权查看")?;
        let executor = self.member(self.executor(task))?;
        let messages = executor.messages.iter()
            .filter(|m| (executor.id == task.id || m.related_task_id == task.id)
                && Member::in_chat(m) && !crate::exchange::private(m))
            .map(chat_record)
            .collect();
        Ok(crate::TaskDetail { task: Self::task_for_display(task, executor), messages })
    }
    pub fn view(&self, aid: &str) -> Result<Snapshot, String> {
        let messages = self.member(aid)?.chat_messages().map(chat_record).collect();
        self.view_with_messages(aid, messages)
    }
    pub fn view_with_messages(&self, aid: &str, messages: Vec<Message>) -> Result<Snapshot, String> {
        let a = self.member(aid)?;
        let contexts = self.members.values().filter(|m| m.id == aid || m.owner_id == aid);
        let mut approvals = Vec::new();
        let (mut running, mut approving, mut queued) = (0, 0, 0);
        for context in contexts {
            let ui_approvals = context
                .approvals
                .iter()
                .filter(|p| p.method != "task_question");
            if ui_approvals.clone().any(|p| p.status == "pending") {
                approving += 1;
            } else if context.in_flight {
                running += 1;
            } else if !context.sending() && context.queue.iter().any(|q| q.status == "queued") {
                queued += 1;
            }
            approvals.extend(ui_approvals.cloned());
        }
        let tasks = self.tasks.iter().filter(|t| self.visible_task(t, aid))
            .map(|t| Self::task_for_display(t, &self.members[self.executor(t)]))
            .collect();
        Ok(Snapshot {
            default_agent_permission: self.default_agent_permission.label().into(),
            channel_enabled: self.channel_enabled,
            telegram_enabled: self.telegram_enabled,
            channel_pending: self.channel_pending(),
            attention: Vec::new(),
            running_session_count: running,
            approval_session_count: approving,
            queued_session_count: queued,
            setup: a.setup().into(),
            permission_mode: a.permission.label().into(),
            effective_permission_mode: a.effective_permission.map(Permission::label).unwrap_or_default().into(),
            permission_detail: a.permission_detail.clone(),
            sequence: self.sequence,
            main_agent_id: self.main.clone(),
            roster_id: self.roster_id().to_owned(),
            selected_agent_id: aid.into(),
            agents: self.members.values().filter(|m| m.owner_id.is_empty()).map(Member::summary).collect(),
            settings: a.settings.clone(),
            main_status: a.status.clone(),
            activity: a.activity.clone(),
            error: a.error.clone(),
            pi_session: a.session.clone(),
            messages,
            received_files: self.delegated_files(aid),
            routines: self.identity_member(aid)?.routines.iter().map(|r| r.view(self.identity_member(aid).unwrap())).collect(),
            tasks,
            approvals,
            memories: a.memories.clone(),
        })
    }
    pub fn creation_permission(&self, args: &Value) -> Result<Permission, String> {
        match args.get("permission") {
            None => Ok(self.default_agent_permission),
            Some(Value::String(mode)) => Permission::parse(mode),
            Some(_) => Err("permission 必须为 ask、auto 或 full".into()),
        }
    }
    pub fn create(&mut self, caller: &str, args: &Value) -> Result<Value, String> {
        self.member(caller)?.require_connection()?;
        let name = required(args, "name")?;
        let mut settings = self.identity_member(caller)?.settings.clone();
        settings.name = name;
        settings.duty.clear();
        if let Some(k) = args["kernel"].as_str() {
            settings.kernel = kernel(k)?.into()
        }
        if settings.kernel != self.member(caller)?.settings.kernel {
            settings.acp_model.clear();
            settings.thinking_effort.clear();
        }
        settings.validate_acp()?;
        let member = Member::new(settings);
        let summary = member.summary();
        self.insert_agent_with_permission(member, self.creation_permission(args)?)?;
        self.member_mut(caller)?.messages.push(Message {
            id: id(),
            role: "agent".into(),
            status: "sent".into(),
            at: now(),
            related_agent_id: summary.id.clone(),
            agent_created: true,
            ..Default::default()
        });
        Ok(json!(summary))
    }
    pub fn insert_agent(&mut self, member: Member) -> Result<(), String> {
        self.insert_agent_with_permission(member, self.default_agent_permission)
    }
    fn insert_agent_with_permission(&mut self, mut member: Member, mode: Permission) -> Result<(), String> {
        if self.members.values().any(|a| a.owner_id.is_empty() && a.settings.name == member.settings.name) {
            return Err("已有同名 Agent，请选择该身份或使用新名字".into());
        }
        member.permission = mode;
        self.members.insert(member.id.clone(), member);
        Ok(())
    }
    pub fn chat(
        &mut self,
        aid: &str,
        mid: String,
        text: String,
        reply: String,
        task_id: String,
        mode: SendMode,
    ) -> Result<(), String> {
        let member = self.member(aid)?;
        member.require_connection()?;
        if self.members.values().filter(|m| m.id == aid || m.owner_id == aid)
            .any(|m| m.messages.iter().any(|msg| msg.id == mid)) {
            return Ok(());
        }
        let quoted = if reply.is_empty() {
            None
        } else {
            Some(
                member
                    .messages
                    .iter()
                    .find(|m| m.id == reply)
                    .ok_or("引用消息不存在")?,
            )
        };
        let body = if let Some(m) = quoted {
            format!("引用消息 [{}]：\n{}\n\n{}", m.id, m.text, text)
        } else {
            text.clone()
        };
        let task_id_was_inferred = task_id.is_empty();
        let explicit = if !task_id.is_empty() {
            Some(task_id)
        } else {
            quoted
                .map(|m| m.related_task_id.clone())
                .filter(|id| !id.is_empty())
        };
        let pending_question = if task_id_was_inferred && !reply.starts_with("question:") {
            // Ordinary chat, including a quote of another message, is not a task answer.
            None
        } else {
            let quoted_qid = reply.strip_prefix("question:");
            let candidates: Vec<(String, String, bool)> = self
                .members
                .values()
                .filter(|m| m.id == aid || m.owner_id == aid)
                .flat_map(|m| {
                    m.approvals
                        .iter()
                        .filter(|p| {
                            if p.status != "pending" || p.method != "task_question" {
                                return false;
                            }
                            if !p.task_id.is_empty() {
                                let Some(t) = self.tasks.iter().find(|t| t.id == p.task_id) else {
                                    return false;
                                };
                                if matches!(t.status.as_str(), "completed" | "cancelled" | "failed" | "unknown") {
                                    return false;
                                }
                                if p.task_revision != 0 && t.revision != p.task_revision {
                                    return false;
                                }
                            }
                            true
                        })
                        .map(|p| {
                            let is_sensitive = p.category.eq_ignore_ascii_case("sensitive");
                            (p.id.clone(), p.task_id.clone(), is_sensitive)
                        })
                })
                .collect();
            if let Some(exact_qid) = quoted_qid {
                candidates
                    .into_iter()
                    .find(|(qid, _, _)| qid == exact_qid)
                    .map(|(qid, qtid, _)| (qid, qtid))
            } else if let Some(ref tid) = explicit {
                let matching: Vec<_> = candidates
                    .into_iter()
                    .filter(|(_, qtid, is_sens)| qtid == tid && !*is_sens)
                    .collect();
                if matching.len() == 1 {
                    matching.into_iter().next().map(|(qid, qtid, _)| (qid, qtid))
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((qid, qtid)) = pending_question {
            let ts = now();
            {
                let a = self.member_mut(aid)?;
                a.messages.push(Message {
                    id: mid,
                    role: "user".into(),
                    text: text.clone(),
                    status: "sent".into(),
                    at: ts.clone(),
                    reply_to: reply,
                    related_task_id: qtid,
                    ..Default::default()
                });
                a.last_active_at = ts;
            }
            self.answer_approval(
                aid,
                &json!({"id": qid, "decision": "accept", "answer": text}),
                true,
            )?;
            return Ok(());
        }
        if reply.starts_with("question:") {
            return Err("该提问已处理或已失效".into());
        }
        let target = if let Some(tid) = explicit {
            let target = self.tasks.iter().position(|t| {
                t.id == tid && self.visible_task(t, aid)
                    && (t.assignee_id == aid || t.id == aid)
                    && !matches!(t.status.as_str(), "unknown" | "completed" | "cancelled" | "failed")
            });
            if target.is_none() && !task_id_was_inferred {
                return Err("找不到可补话的指定事项".into());
            }
            target
        } else if reply.is_empty() {
            let mut iter = self.tasks.iter().enumerate().filter(|(_, t)| {
                t.assignee_id == aid && self.executor(t) == aid
                    && matches!(
                        t.status.as_str(),
                        "queued" | "running" | "waiting"
                    )
            });
            let first = iter.next().map(|(idx, _)| idx);
            if iter.next().is_none() { first } else { None }
        } else {
            None
        };
        if let Some(idx) = target {
            self.supplement(idx, mid, text, body, reply, "user", None)?;
        } else {
            self.member_mut(aid)?.enqueue_chat(mid, body, text, reply, mode);
        }
        Ok(())
    }
    fn supplement(&mut self, idx: usize, mid: String, text: String, body: String,
        reply: String, role: &str, cap: Option<Permission>) -> Result<(), String> {
        let target = self.executor(&self.tasks[idx]).to_owned();
        let task = &mut self.tasks[idx];
        if !mid.starts_with("ui-event-") {
            task.goal.push_str(&format!("\n补充要求：{text}"));
        }
        task.revision += 1;
        task.status = "queued".into();
        task.review.clear();
        task.result.clear();
        task.error.clear();
        if let Some(cap) = cap {
            task.permission_ceiling = cap.min(task_ceiling(task)).label().into();
        }
        let tid = task.id.clone();
        let revision = task.revision;
        let owner = task.assignee_id.clone();
        let requester = task.requester_id.clone();
        let instructions = format!("事项 {tid} 第 {revision} 版：\n{}\n当前输入：{body}", task.goal);
        let member = self.member_mut(&target)?;
        for p in &mut member.approvals {
            if p.status == "pending"
                && p.task_id == tid
                && p.task_revision < revision
            {
                p.status = "expired".into();
            }
        }
        let mut superseded = Vec::new();
        member.queue.retain(|q| {
            if q.assignment.as_ref() == Some(&tid) && q.status == "queued" {
                superseded.push(q.id.clone());
                return false;
            }
            true
        });
        for msg in member.messages.matching_mut(|m| superseded.contains(&m.id)) {
            msg.status = "superseded".into();
        }
        let visible = if role == "user" { text } else { String::new() };
        member.enqueue(mid, instructions, visible, role, reply, Some(tid.clone()));
        let q = member.queue.last_mut().unwrap();
        q.revision = revision;
        q.permission_cap = cap;
        self.member_mut(&requester)?.link(String::new(), &owner, &tid);
        Ok(())
    }
    pub fn assign(
        &mut self,
        from: &str,
        args: &Value,
        resume: bool,
        user: bool,
        root: &std::path::Path,
    ) -> Result<Value, String> {
        self.member(from)?.require_connection()?;
        let goal = required(args, "goal")?;
        let identity = self.member(from)?.identity().to_owned();
        let caller_cap = if user {
            None
        } else {
            let m = &self.members[from];
            let base = m
                .effective_permission
                .map(|p| p.min(m.permission))
                .unwrap_or(m.permission);
            let turn_cap = m
                .queue
                .iter()
                .find(|q| q.status == "sending")
                .and_then(|q| q.permission_cap)
                .map(|c| c.min(base))
                .unwrap_or(base);
            Some(turn_cap)
        };
        let requested_perm = match args.get("permission").and_then(Value::as_str) {
            Some(s) if !s.trim().is_empty() => Some(Permission::parse(s)?),
            _ => None,
        };
        let mut warnings: Vec<String> = Vec::new();
        let mut effective_cap = caller_cap;
        let mut task = if resume {
            let idx = self
                .tasks
                .iter()
                .position(|t| t.id == text(args, "id") && self.can_direct(t, from, user))
                .ok_or("找不到可继续的事项")?;
            let t = &self.tasks[idx];
            match t.status.as_str() {
                "queued" | "running" | "waiting" => {
                    let tid = t.id.clone();
                    let assignee = t.assignee_id.clone();
                    self.supplement(
                        idx,
                        id(),
                        goal.clone(),
                        goal,
                        String::new(),
                        if user { "user" } else { "agent" },
                        caller_cap,
                    )?;
                    return Ok(json!({"id":tid,"agent_id":assignee,"status":"queued"}));
                }
                "cancelled" | "completed" if !user && self.development(t).is_some() => {
                    return Err("开发任务已停止或已完成，只能由用户直接恢复".into());
                }
                "completed" | "review" | "failed" | "cancelled" => {
                    let mut cloned = t.clone();
                    if cloned.original_goal.is_empty() {
                        cloned.original_goal = cloned.goal.clone();
                    }
                    if !cloned.goal.is_empty() {
                        cloned.trace.push_str(&format!(
                            "\n第 {} 版要求（{}）：{}\n",
                            cloned.revision, cloned.status, cloned.goal
                        ));
                    }
                    if !cloned.cwd.is_empty() && !std::path::Path::new(&cloned.cwd).is_dir() {
                        warnings.push(format!(
                            "原工作目录已不存在：{}，后续执行可能需要先确认目录",
                            cloned.cwd
                        ));
                    }
                    let exec_id = self.executor(&cloned).to_owned();
                    if self.members.get(&exec_id).is_some_and(|m| m.session.is_empty()) {
                        warnings.push("原会话上下文不可恢复，已开启新会话延续".into());
                    }
                    cloned
                }
                _ => return Err("请先核查该事项的执行结果".into()),
            }
        } else {
            let development = self.development_start(from, args)?;
            let to = match args.get("target_id") {
                Some(value) => {
                    let raw = value.as_str().ok_or("target_id 必须是 Agent ID")?;
                    self.resolve_agent_filter(raw).unwrap_or_else(|| raw.to_owned())
                }
                None => identity.clone(),
            };
            let to = to.as_str();
            self.member(to)?.require_connection()?;
            if !self.members[to].owner_id.is_empty() {
                return Err("目标必须是 Agent 身份".into());
            }
            let handoff = args.get("handoff").and_then(Value::as_bool).unwrap_or(false);
            let target_perm = self.members[to].permission;
            let max_allowed = caller_cap.unwrap_or(Permission::Full).min(target_perm);
            if let Some(req) = requested_perm {
                if req > max_allowed {
                    return Err(format!(
                        "无权为任务授予 {} 权限（当前可用上限为 {}）",
                        req.label(),
                        max_allowed.label()
                    ));
                }
                effective_cap = Some(req);
            } else if let Some(c) = caller_cap {
                effective_cap = Some(c.min(target_perm));
            }
            let parent = if user || handoff {
                None
            } else {
                self.members[from]
                    .queue
                    .iter()
                    .find(|q| q.status == "sending")
                    .and_then(|q| q.assignment.clone())
            };
            let mut task = Task {
                id: id(),
                title: required(args, "title")?,
                original_goal: goal.clone(),
                handoff,
                requester_id: identity.clone(),
                assignee_id: to.to_owned(),
                parent_id: parent.unwrap_or_default(),
                cwd: self.member(to)?.settings.workspace.clone(),
                ..Default::default()
            };
            if to != identity && !handoff {
                let mut ancestor = self.tasks.iter().find(|t| t.id == task.parent_id);
                while let Some(p) = ancestor {
                    if p.requester_id == to {
                        return Err("不能向当前事项链上的 Agent 循环派发".into());
                    }
                    ancestor = self.tasks.iter().find(|t| t.id == p.parent_id);
                }
            }
            // Always create an isolated background Member for delegated tasks (both self and cross-Agent)
            let mut context = Member::new(self.members[to].settings.clone());
            if to == identity {
                context
                    .settings
                    .workspace
                    .clone_from(&self.members[from].running_engine().0.workspace);
            }
            context.development = development;
            context.id = task.id.clone();
            context.owner_id = to.to_owned();
            context.permission = effective_cap.unwrap_or(target_perm).min(target_perm);
            let requested_model = text(args, "model").trim().to_owned();
            if !requested_model.is_empty() {
                match context.settings.kernel.as_str() {
                    "codex" => context.settings.codex_model = requested_model.clone(),
                    "pi" | "claude" => context.settings.model = requested_model.clone(),
                    _ => context.settings.acp_model = requested_model.clone(),
                }
                task.model = requested_model;
            }
            let requested_cwd = text(args, "cwd").trim().to_owned();
            if !requested_cwd.is_empty() {
                let path = std::path::Path::new(&requested_cwd);
                if !path.is_absolute() || !path.is_dir() {
                    return Err(format!("cwd 必须是已存在的绝对目录路径：{requested_cwd}"));
                }
                let canon = fs::canonicalize(path).map_err(|e| format!("无法访问目录：{e}"))?;
                if let Ok(root_canon) = fs::canonicalize(root)
                    && (canon == root_canon || canon.starts_with(root_canon.join("agents")))
                {
                    return Err("不能将工作空间内部状态目录指定为任务工作目录".into());
                }
                context.settings.workspace = dunce::simplified(&canon).to_string_lossy().into_owned();
                if !args["worktree"].is_null() {
                    crate::execution_dir::configure(&mut context, &args["worktree"], root)?;
                }
            } else {
                crate::execution_dir::configure(&mut context, &args["worktree"], root)?;
            }
            task.cwd = context.settings.workspace.clone();
            self.members.insert(context.id.clone(), context);
            task
        };
        let to = task.assignee_id.clone();
        let target = self.executor(&task).to_owned();
        task.goal = goal.clone();
        task.status = "queued".into();
        task.revision += 1;
        let new_rev = task.revision;
        let task_id_for_expire = task.id.clone();
        if let Some(exec_member) = self.members.get_mut(&target) {
            for p in &mut exec_member.approvals {
                if p.status == "pending"
                    && p.task_id == task_id_for_expire
                    && p.task_revision < new_rev
                {
                    p.status = "expired".into();
                }
            }
        }
        task.result.clear();
        task.review.clear();
        task.error.clear();
        task.turn.clear();
        let mid = id();
        let source = self.member(from)?.settings.name.clone();
        let visible = if task.handoff {
            format!("{} 独立移交：{}\n{}", source, task.title, goal)
        } else {
            format!("{} 委派：{}\n{}", source, task.title, goal)
        };
        let mut body = if task.handoff {
            format!(
                "{}\n事项编号 {}，要求版本 {}（独立移交模式）。请独立完成并直接向用户汇报结果，无需向原委托方回传审阅。",
                visible, task.id, task.revision
            )
        } else {
            format!(
                "{}\n事项编号 {}，要求版本 {}。请处理或委派后续工作，将本回合的结果交回委托方。",
                visible, task.id, task.revision
            )
        };
        if self.member(&target)?.development.is_some() {
            body.push_str("\n这是已登记的开发任务，先用 task_read 核对本事项与上次进度，继续执行并用 task_checkpoint 保存进展。");
        }
        if !warnings.is_empty() {
            body.push_str("\n\n环境提醒：\n");
            for w in &warnings {
                body.push_str(&format!("- {w}\n"));
            }
        }
        if let Some(mode) = effective_cap {
            task.permission_ceiling = mode.min(task_ceiling(&task)).label().into();
        }
        let a = self.member_mut(&target)?;
        a.enqueue(
            mid,
            body,
            String::new(),
            "agent",
            String::new(),
            Some(task.id.clone()),
        );
        a.queue.last_mut().unwrap().revision = task.revision;
        a.queue.last_mut().unwrap().permission_cap = effective_cap;
        a.messages.last_mut().unwrap().related_agent_id = identity;
        self.member_mut(from)?.link(String::new(), &to, &task.id);
        let handoff_flag = task.handoff;
        let cwd_out = task.cwd.clone();
        let perm_out = task.permission_ceiling.clone();
        let model_out = task.model.clone();
        if let Some(t) = self.tasks.iter_mut().find(|t| t.id == task.id) {
            *t = task.clone()
        } else {
            self.tasks.push(task.clone())
        }
        Ok(json!({
            "id": task.id,
            "agent_id": to,
            "session_id": self.member(&target).map(|m| m.session.clone()).unwrap_or_default(),
            "status": "queued",
            "handoff": handoff_flag,
            "cwd": cwd_out,
            "permission": perm_out,
            "model": model_out,
            "warnings": warnings,
        }))
    }
    pub fn stop_task_tree(
        &mut self,
        caller: &str,
        tid: &str,
        user: bool,
        cascade: bool,
    ) -> Result<(Vec<(String, String)>, Value), String> {
        if !cascade {
            let active = self.stop_task(caller, tid, user)?;
            let mut actives = Vec::new();
            if let Some(pair) = active {
                actives.push(pair);
            }
            return Ok((actives, json!({"id": tid, "cascade": false, "stopped": [tid]})));
        }
        // Verify caller can direct the root task
        let _root_idx = self
            .tasks
            .iter()
            .position(|t| t.id == tid && self.can_direct(t, caller, user))
            .ok_or("找不到相关事项")?;
        // Collect subtree in pre-order (root first, then descendants) so cancelled children
        // do not enqueue spurious cancellation reports into parents that are also being stopped.
        fn collect_preorder(tasks: &[Task], parent: &str, out: &mut Vec<String>) {
            out.push(parent.to_owned());
            let children: Vec<String> = tasks
                .iter()
                .filter(|t| t.parent_id == parent)
                .map(|t| t.id.clone())
                .collect();
            for c in children {
                collect_preorder(tasks, &c, out);
            }
        }
        let mut order = Vec::new();
        collect_preorder(&self.tasks, tid, &mut order);
        let mut actives = Vec::new();
        let mut items = Vec::new();
        for task_id in &order {
            let Some(idx) = self.tasks.iter().position(|t| t.id == *task_id) else {
                continue;
            };
            let prev = self.tasks[idx].status.clone();
            let title = self.tasks[idx].title.clone();
            let agent_id = self.tasks[idx].assignee_id.clone();
            if matches!(prev.as_str(), "completed" | "failed" | "cancelled") {
                items.push(json!({
                    "id": task_id,
                    "title": title,
                    "agent_id": agent_id,
                    "previous_status": prev,
                    "status": prev,
                    "action": "already_finished",
                }));
                continue;
            }
            // Stop already-authorized task in subtree directly
            match self.stop_task_by_idx(idx) {
                Ok(Some(pair)) => {
                    actives.push(pair);
                    items.push(json!({
                        "id": task_id,
                        "title": title,
                        "agent_id": agent_id,
                        "previous_status": prev,
                        "status": "stopping",
                        "action": "cancelling_active_turn",
                    }));
                }
                Ok(None) => {
                    let cur = self
                        .tasks
                        .iter()
                        .find(|t| t.id == *task_id)
                        .map(|t| t.status.clone())
                        .unwrap_or_else(|| "cancelled".into());
                    items.push(json!({
                        "id": task_id,
                        "title": title,
                        "agent_id": agent_id,
                        "previous_status": prev,
                        "status": cur,
                        "action": "cancelled",
                    }));
                }
                Err(e) => {
                    items.push(json!({
                        "id": task_id,
                        "title": title,
                        "agent_id": agent_id,
                        "previous_status": prev,
                        "status": prev,
                        "action": format!("skipped: {e}"),
                    }));
                }
            }
        }
        Ok((
            actives,
            json!({
                "id": tid,
                "cascade": true,
                "total": items.len(),
                "items": items,
            }),
        ))
    }
    pub fn stop_task(
        &mut self, caller: &str, tid: &str, user: bool,
    ) -> Result<Option<(String, String)>, String> {
        let idx = self.tasks.iter().position(|t| t.id == tid && self.can_direct(t, caller, user))
            .ok_or("找不到相关事项")?;
        self.stop_task_by_idx(idx)
    }
    fn stop_task_by_idx(&mut self, idx: usize) -> Result<Option<(String, String)>, String> {
        let task = &self.tasks[idx];
        let tid = task.id.clone();
        let target = self.executor(task).to_owned();
        let worker = self.member(&target)?;
        let inputs: Vec<_> = worker.queue.iter()
            .filter(|q| q.assignment.as_deref() == Some(tid.as_str())).cloned().collect();
        if inputs.is_empty() {
            if task.status == "cancelled" { return Ok(None); }
            if task.status != "waiting" { return Err("事项未在执行".into()); }
            // Waiting for a child owns no engine turn to interrupt.
            let cap = task_ceiling(task).min(worker.effective_permission.unwrap_or_default());
            let ev_assignee = self.tasks[idx].assignee_id.clone();
            let ev_title = self.tasks[idx].title.clone();
            let ev_rev = self.tasks[idx].revision;
            let ev_depth = self.tasks[idx].event_chain_depth.min(u8::MAX as u32) as u8;
            self.tasks[idx].status = "cancelled".into();
            self.tasks[idx].error = "事项已取消".into();
            if let Some(m) = self.members.get_mut(&target) {
                m.expire_task_questions(&tid, None);
            }
            self.report(idx, cap);
            self.dispatch_event_internal(
                None,
                "task_cancelled",
                &ev_assignee,
                &tid,
                json!({"task_id": tid, "title": ev_title, "status": "cancelled"}),
                &format!("task:{tid}:{ev_rev}:cancelled"),
                ev_depth,
            );
            return Ok(None);
        }
        let mut active = None;
        for q in inputs {
            if q.status == "queued" {
                self.finish(&target, &q, "", "cancelled", "事项已取消");
            } else if q.status == "sending" {
                self.member_mut(&target)?.begin_stop(&q.id);
                active = Some((target.clone(), q.id));
            }
        }
        Ok(active)
    }
    pub fn finish(&mut self, aid: &str, q: &Input, reply: &str, status: &str, reason: &str) {
        let a = self.members.get_mut(aid).unwrap();
        a.last_active_at = now();
        if matches!(status, "cancelled" | "failed" | "unknown") {
            a.begin_stop(&q.id);
        }
        let (executed, _) = a.running_engine();
        if status == "unknown" && !matches!(executed.kernel.as_str(), "" | "pi") {
            if let Ok(dir) = fs::canonicalize(&executed.workspace) {
                self.uncertain_dirs.entry(dir).or_default().push(q.id.clone());
            }
        }
        // The first *delivered* input owns the handoff. A switch during
        // startup may already have pinned this job to an older session, so
        // consult the durable queue entry rather than the worker's snapshot.
        if matches!(status, "not_sent" | "unsent")
            && let Some(index) = a.queue.iter().position(|input| input.id == q.id)
            && a.engine_for(Some(&a.queue[index])).1 == a.session
            && let Some(history) = a.queue[index].handoff.take()
            && !a.queue.iter().any(|input| input.status == "handoff")
        {
            a.queue_handoff(history);
        }
        if matches!(q.status.as_str(), "sending" | "queued") {
            a.finish_guidance(q, status);
        }
        if status == "not_sent" {
            a.delivery(&q.id, "not_sent");
        } else if status == "unsent" {
            a.delivery(&q.id, "paused");
        } else {
            a.queue.retain(|i| i.id != q.id);
        }
        if !a.queue.iter().any(|q| q.status == "sending") {
            a.status = if matches!(status, "failed" | "unknown" | "unsent" | "not_sent") {
                "error"
            } else {
                "idle"
            }
            .into();
            a.activity.clear();
            a.error = if status == "cancelled" { String::new() } else { reason.into() };
        }
        for m in a.messages.matching_mut(|m| m.id == q.id || q.joined.contains(&m.id)) {
            m.status_detail = reason.to_owned();
            m.status = match status {
                "review" => "sent",
                "unsent" => continue,
                "unknown" => "interrupted",
                other => other,
            }
            .into();
        }
        if let Some(rid) = q.id.strip_prefix("routine:").and_then(|v| v.split(':').next())
            && let Some(r) = a.routines.iter_mut().find(|r| r.plan.id == rid)
        {
            r.plan.last_result = if reason.is_empty() {
                reply.into()
            } else {
                r.errors.insert(q.id.clone(), reason.into());
                format!("执行未完成 · {reason}")
            };
        }
        let output_id = format!("reply:{}", q.id);
        let streamed = a.messages.by_id_mut(&output_id);
        let reply_status = if status == "review" {
            "sent"
        } else {
            "interrupted"
        };
        if let Some(existing) = streamed {
            if existing.status == "streaming" {
                existing.status = reply_status.into();
            }
            if existing.status == "interrupted" && existing.status_detail.is_empty() {
                existing.status_detail = reason.to_owned();
            }
        } else if !reply.is_empty() {
            let reply_to = a.messages.iter().find(|m| m.id == q.id)
                .map(|m| m.reply_to.clone()).unwrap_or_default();
            a.messages.push(Message {
                id: output_id,
                role: "assistant".into(),
                text: reply.into(),
                status: reply_status.into(),
                status_detail: reason.to_owned(),
                at: now(),
                reply_to,
                related_task_id: q.assignment.clone().unwrap_or_default(),
                ..a.reply_envelope(q)
            });
        }
        for p in &mut a.approvals {
            if p.status == "pending"
                && p.method != "task_question"
                && !a.queue.iter().any(|q| q.status == "sending")
            {
                p.status = "expired".into()
            }
        }
        self.channel_finish(aid, q, reply, status);
        if self.channel_inquiry(&q.id) { return; }
        let Some(tid) = &q.assignment else { return };
        let a = self.members.get_mut(aid).unwrap();
        let waiting = status == "review"
            && self.tasks.iter().any(|t| {
                t.parent_id == *tid
                    && !matches!(t.status.as_str(), "completed" | "failed" | "cancelled")
            });
        let Some(idx) = self.tasks.iter().position(|t| &t.id == tid) else { return };
        let t = &mut self.tasks[idx];
        if q.revision != 0 && t.revision != q.revision {
            t.trace.push_str(&format!(
                "\n第 {} 版执行记录（已被新要求替代）：{} {}\n",
                q.revision, status, reply
            ));
            return;
        }
        if matches!(t.status.as_str(), "completed" | "cancelled") {
            return;
        }
        if waiting {
            t.status = "waiting".into();
            return;
        }
        let has_pending_question = a.approvals.iter().any(|p| {
            p.status == "pending"
                && p.method == "task_question"
                && p.task_id == *tid
                && (p.task_revision == 0 || p.task_revision == t.revision)
        });
        if t.handoff && status == "review" && has_pending_question {
            t.status = "waiting".into();
            t.result = reply.into();
            t.error = reason.into();
            return;
        }
        if t.handoff {
            t.status = if status == "review" {
                "completed".into()
            } else {
                status.into()
            };
            t.result = reply.into();
            t.error = reason.into();
            if matches!(status, "failed" | "cancelled" | "unknown") {
                a.retire_task_inputs(tid, t.revision);
                a.expire_task_questions(tid, Some(t.revision));
            }
            let assignee_id = t.assignee_id.clone();
            let title = t.title.clone();
            let tid_owned = t.id.clone();
            let rev = t.revision;
            let final_status = t.status.clone();
            let ev_depth = q.event_chain_depth.max(t.event_chain_depth.min(u8::MAX as u32) as u8);
            let summary = if reason.is_empty() {
                format!("独立移交任务「{title}」已完成（{final_status}）：\n{reply}")
            } else {
                format!("独立移交任务「{title}」结束（{final_status} · {reason}）：\n{reply}")
            };
            if let Some(main_assignee) = self.members.get_mut(&assignee_id) {
                main_assignee.link(summary, &assignee_id, &tid_owned);
            }
            if matches!(final_status.as_str(), "completed" | "failed" | "cancelled") {
                let ev = format!("task_{final_status}");
                let dk = format!("task:{tid_owned}:{rev}:{final_status}");
                self.dispatch_event_internal(
                    None,
                    &ev,
                    &assignee_id,
                    &tid_owned,
                    json!({"title": title, "status": final_status, "result": reply}),
                    &dk,
                    ev_depth,
                );
            }
            return;
        }
        t.status = status.into();
        t.result = reply.into();
        t.error = reason.into();
        if matches!(status, "failed" | "cancelled" | "unknown") {
            a.retire_task_inputs(tid, t.revision);
            a.expire_task_questions(tid, Some(t.revision));
        }
        let ev_assignee = t.assignee_id.clone();
        let ev_tid = t.id.clone();
        let ev_title = t.title.clone();
        let ev_rev = t.revision;
        let ev_status = t.status.clone();
        let ev_depth = q.event_chain_depth.max(t.event_chain_depth.min(u8::MAX as u32) as u8);
        // A user-authored revision may have no input cap. Carry the task ceiling
        // and the worker's confirmed mode onto the automatic report turn.
        let report_permission = q.permission_cap.unwrap_or(Permission::Full)
            .min(task_ceiling(t))
            .min(a.effective_permission.unwrap_or_default());
        self.report(idx, report_permission);
        if matches!(ev_status.as_str(), "completed" | "review" | "failed" | "cancelled") {
            let ev = format!("task_{ev_status}");
            let dk = format!("task:{ev_tid}:{ev_rev}:{ev_status}");
            self.dispatch_event_internal(
                None,
                &ev,
                &ev_assignee,
                &ev_tid,
                json!({"title": ev_title, "status": ev_status, "result": reply}),
                &dk,
                ev_depth,
            );
        }
    }
    fn report(&mut self, idx: usize, report_permission: Permission) {
        let t = &self.tasks[idx];
        let tid = &t.id;
        if t.handoff {
            // A waiting task has no active turn, so cancellation bypasses finish().
            if let Some(owner) = self.members.get_mut(&t.assignee_id) {
                let summary = format!("独立移交任务「{}」结束（{}）：{}", t.title, t.status, t.error);
                owner.link(summary, &t.assignee_id, tid);
            }
            return;
        }
        let worker = &self.members[self.executor(t)];
        let assignee = t.assignee_id.clone();
        let requester = t.requester_id.clone();
        let parent = t.parent_id.clone();
        let report = format!(
            "{} 的事项报告：{}（task_id={}，requirements_revision={}，worker_request_id={}，{}）\n{}\n{}",
            worker.settings.name, t.title, t.id, t.revision, t.turn, t.status, t.result, t.error
        );
        let instructions = match t.status.as_str() {
            "cancelled" => "该事项已停止，保留此记录，等待新的要求。",
            "unknown" => "该事项的执行结果待核查，请保留现场，等待用户核实。",
            _ => "请对照要求检查，再用 task_review 或 task_continue 跟进。",
        };
        let read = format!("以下是执行结果材料：\n{report}\n{instructions}");
        let parent_task = self.tasks.iter().find(|p| p.id == parent);
        let parent_assignment = parent_task.map(|p| p.id.clone());
        let revision = parent_task.map(|p| p.revision).unwrap_or(0);
        let report_chain_depth = t
            .event_chain_depth
            .max(parent_task.map(|p| p.event_chain_depth).unwrap_or(0))
            .min(u8::MAX as u32) as u8;
        let destination = parent_task.map(|p| self.executor(p).to_owned()).unwrap_or(requester);
        let recipient = self.members.get_mut(&destination).unwrap();
        if parent_task.is_some_and(|p| !matches!(p.status.as_str(), "queued" | "running" | "waiting")) {
            // Preserve a late child's evidence without restarting a cancelled or uncertain parent.
            recipient.link(String::new(), &assignee, tid);
            return;
        }
        recipient.enqueue(
            id(),
            read,
            String::new(),
            "agent",
            String::new(),
            parent_assignment,
        );
        let last_q = recipient.queue.last_mut().unwrap();
        last_q.revision = revision;
        last_q.permission_cap = Some(report_permission);
        last_q.event_chain_depth = report_chain_depth;
        let msg = recipient.messages.last_mut().unwrap();
        msg.related_agent_id = assignee;
        msg.related_task_id = tid.clone();
    }
    pub fn recover(&mut self) {
        for event in &mut self.event_log {
            crate::events::restrict_approval_payload(&event.event_type, &mut event.payload);
        }
        for member in self.members.values_mut(){ member.migrate_routines(); }
        // Freeze every interrupted task before generating any child reports. Both
        // sides of a nested delegation may have been running when the daemon died.
        for member in self.members.values() {
            for q in member.queue.iter().filter(|q| q.status == "sending") {
                if !self.channel_inquiry(&q.id) && let Some(task) = self.tasks.iter_mut().find(|t| Some(&t.id) == q.assignment.as_ref()
                    && (q.revision == 0 || t.revision == q.revision) && t.status != "completed") {
                    task.status = "unknown".into();
                }
            }
        }
        let ids: Vec<_> = self.members.keys().cloned().collect();
        for aid in ids {
            let member = self.members.get_mut(&aid).unwrap();
            if member.settings.kernel == "wuu" {
                member.settings.kernel.clear();
            }
            let inflight: Vec<_> = self.members[&aid]
                .queue
                .iter()
                .filter(|q| q.status == "sending")
                .cloned()
                .collect();
            for q in inflight {
                self.finish(
                    &aid,
                    &q,
                    "",
                    "unknown",
                    "后台重启，执行结果待核查，不会自动重发",
                )
            }
            let a = self.members.get_mut(&aid).unwrap();
            a.in_flight = false;
            for approval in &mut a.approvals {
                if approval.status == "pending" && approval.method != "task_question" {
                    approval.status = "expired".into();
                }
            }
            if a.status != "error" {
                a.status = "idle".into();
                a.activity.clear()
            }
        }
        // Also cover queues written by an earlier version before it shut down.
        for task in self.tasks.iter().filter(|t| t.status == "unknown") {
            let target = if self.members.contains_key(&task.id) { &task.id } else { &task.assignee_id };
            if let Some(member) = self.members.get_mut(target) {
                member.retire_task_inputs(&task.id, task.revision);
                member.expire_task_questions(&task.id, Some(task.revision));
            }
        }
    }
}
pub fn task_ceiling(task: &Task) -> Permission {
    match task.permission_ceiling.as_str() {
        "full" | "" => Permission::Full,
        "auto" => Permission::Auto,
        _ => Permission::Ask,
    }
}
pub fn kernel(value: &str) -> Result<&str, String> {
    match value {
        "pi" | "codex" | "claude" | "devin" | "cursor" | "opencode" | "gemini" | "copilot"
        | "kimi" | "qwen" | "dsh" | "grok" | "goose" | "antigravity" | "kiro" | "amp" | "qoder"
        | "custom" => Ok(value),
        _ => Err("不支持的内核".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_chat_keeps_cards_and_authored_text_without_internal_prose() {
        let mut w = configured_workspace();
        let aid = w.main.clone();
        let a = w.member_mut(&aid).unwrap();
        for (id, role, text) in [
            ("user", "user", "已创建 阿青"),
            ("reply:user", "assistant", "展示了 1 个文件"),
            ("link", "agent", "阿青 的事项报告：内部编号"),
            ("ui-event-submit", "user", "内部提交数据"),
            ("files", "assistant", "展示了 1 个文件"),
        ] {
            a.messages.push(Message {
                id: id.into(), role: role.into(), text: text.into(), status: "sent".into(),
                ..Default::default()
            });
        }
        a.messages[2].related_task_id = "task".into();
        a.messages[4].content.push(Presentation {
            kind: "files".into(), version: 1, data: json!({"caption":"","files":[{}]}).to_string(),
            ..Default::default()
        });
        let view = w.view(&aid).unwrap();
        let texts = view.messages.iter().map(|m| m.text.as_str()).collect::<Vec<_>>();
        assert_eq!(texts, ["已创建 阿青", "展示了 1 个文件", "", ""]);
        assert_eq!(view.messages[2].related_task_id, "task");
        assert_eq!(view.messages[3].content.len(), 1);
        assert!(w.search("内部").is_empty());
        assert_eq!(view.agents[0].last_message, "展示了 1 个文件");
        assert_eq!(view.agents[0].last_incoming_id, "files");
    }

    #[test]
    fn authored_agent_messages_and_handoff_results_survive_reload() {
        let mut w = configured_workspace();
        let aid = w.main.clone();
        let a = w.member_mut(&aid).unwrap();
        a.enqueue("direct".into(), "内部路由信息".into(), "问问你还差什么？".into(),
            "agent", String::new(), None);
        a.link("移交结果：已完成核对".into(), &aid, "task");
        a.link(String::new(), &aid, "task");
        let restored: Workspace = serde_json::from_value(json!(w)).unwrap();
        let view = restored.view(&aid).unwrap();
        assert_eq!(view.messages[0].text, "问问你还差什么？");
        assert_eq!(view.messages[1].text, "移交结果：已完成核对");
        assert!(view.messages[2].text.is_empty());
        assert!(view.agents[0].last_message.is_empty());
        assert!(restored.search("内部路由信息").is_empty());
    }

    #[test]
    fn sidebar_incoming_id_tracks_completed_public_replies_across_reload() {
        let mut w = configured_workspace();
        let aid = w.main.clone();
        let a = w.member_mut(&aid).unwrap();
        assert!(a.summary().last_incoming_id.is_empty());
        for (id, role, status, text) in [
            ("reply:1", "assistant", "sent", "收到"),
            ("outgoing", "user", "sent", "继续"),
            ("empty", "assistant", "sent", "  "),
            ("partial", "assistant", "interrupted", "中断"),
            ("private", "assistant", "sent", "内部"),
            ("reply:2", "assistant", "streaming", "好的"),
        ] {
            let mut m = Message {
                id: id.into(), role: role.into(), status: status.into(), text: text.into(),
                ..Default::default()
            };
            if id == "private" {
                m.exchange_from = aid.clone();
                m.exchange_to = "other".into();
            }
            a.messages.push(m);
            assert_eq!(a.summary().last_message, "收到", "{id}");
        }
        assert_eq!(a.summary().last_incoming_id, "reply:1");
        a.messages.last_mut().unwrap().status = "sent".into();
        let restored: Workspace = serde_json::from_value(json!(w)).unwrap();
        let view = restored.view(&aid).unwrap();
        assert_eq!(view.agents[0].last_incoming_id, "reply:2");
        assert_eq!(view.agents[0].last_message, "好的");
    }

    #[test]
    fn sidebar_preview_requires_a_reply_and_bounds_unicode() {
        let mut member = Member::new(Settings::default());
        let sent = |role: &str, text: &str| Message {
            role: role.into(), status: "sent".into(), text: text.into(), ..Default::default()
        };
        member.messages.push(sent("user", "你好"));
        assert!(member.summary().last_message.is_empty());
        member.messages.push(sent("assistant", "最近\n 回复\t内容"));
        assert_eq!(member.summary().last_message, "最近 回复 内容");
        member.messages.push(sent("assistant", &"海".repeat(200)));
        assert_eq!(member.summary().last_message, "海".repeat(180));
    }

    fn configured_workspace() -> Workspace {
        let mut w = Workspace::new(std::path::Path::new("/tmp"));
        let m = w.members.get_mut(&w.main).unwrap();
        m.settings.name = "协调员".into();
        m.settings.kernel = "pi".into();
        w
    }
    #[test]
    fn explicit_creation_permission_is_local_to_one_agent() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        w.default_agent_permission = Permission::Auto;
        for mode in [Permission::Ask, Permission::Auto, Permission::Full] {
            let agent = w.create(&main, &json!({"name":mode.label(),"permission":mode})).unwrap();
            assert_eq!(w.member(agent["id"].as_str().unwrap()).unwrap().permission, mode);
            assert_eq!(w.default_agent_permission, Permission::Auto);
        }
        for invalid in [json!(null), json!(""), json!("admin"), json!(true)] {
            assert!(w.create(&main, &json!({"name":"invalid","permission":invalid})).is_err());
        }
        assert_eq!(w.members.len(), 4);
    }

    #[test]
    fn new_agent_permission_is_persistent_and_only_applies_at_insertion() {
        let mut legacy = json!(configured_workspace());
        legacy.as_object_mut().unwrap().remove("default_agent_permission");
        let mut w: Workspace = serde_json::from_value(legacy).unwrap();
        let main = w.main.clone();
        w.member_mut(&main).unwrap().permission = Permission::Full;
        assert_eq!(w.view(&main).unwrap().default_agent_permission, "ask");
        let first = w.create(&main, &json!({"name":"A"})).unwrap();
        let a = first["id"].as_str().unwrap();
        w.default_agent_permission = Permission::Auto;
        let mut w: Workspace = serde_json::from_value(json!(w)).unwrap();
        assert_eq!(w.view(a).unwrap().default_agent_permission, "auto");
        let b = create(&mut w, a, "B", "pi");
        w.default_agent_permission = Permission::Full;
        let c = Member::new(Settings { name: "C".into(), ..Default::default() });
        let id = c.id.clone();
        w.insert_agent(c).unwrap();
        w.default_agent_permission = Permission::Ask;
        assert_eq!(w.member(a).unwrap().permission, Permission::Ask);
        assert_eq!(w.member(&b).unwrap().permission, Permission::Auto);
        assert_eq!(w.member(&id).unwrap().permission, Permission::Full);
        assert_eq!(w.member(&main).unwrap().permission, Permission::Full);
    }

    fn create(w: &mut Workspace, owner: &str, name: &str, kernel: &str) -> String {
        text(
            &w.create(
                owner,
                &json!({"name":name,"kernel":kernel}),
            )
            .unwrap(),
            "id",
        )
    }
    fn assign(w: &mut Workspace, from: &str, to: &str) -> String {
        text(
            &w.assign(
                from,
                &json!({"title":"核验","goal":"检查原始记录","target_id":to}),
                false,
                false,
                std::path::Path::new("/tmp"),
            )
            .unwrap(),
            "id",
        )
    }
    #[test]
    fn task_detail_is_read_only_scoped_to_the_visible_task_and_its_executor() {
        let mut w = configured_workspace();
        let requester = w.main.clone();
        let worker = create(&mut w, &requester, "执行者", "pi");
        let outsider = create(&mut w, &requester, "其他", "pi");
        let first = assign(&mut w, &requester, &worker);
        let second = assign(&mut w, &requester, &worker);
        w.member_mut(&first).unwrap().messages.push(Message {
            id: "first-result".into(), role: "assistant".into(), text: "第一项结果".into(),
            ..Default::default()
        });
        w.member_mut(&second).unwrap().messages.push(Message {
            id: "second-result".into(), role: "assistant".into(), text: "第二项结果".into(),
            ..Default::default()
        });
        let before = serde_json::to_value(&w).unwrap();
        let detail = w.task_detail(&requester, &first).unwrap();
        assert_eq!(detail.task.id, first);
        assert_eq!(detail.messages.iter().filter(|m| m.text == "第一项结果").count(), 1);
        assert!(!detail.messages.iter().any(|m| m.text == "第二项结果"));
        assert_eq!(w.task_detail(&worker, &first).unwrap().task.id, first);
        assert!(w.task_detail(&outsider, &first).is_err());
        assert!(w.task_detail(&requester, "missing").is_err());
        assert_eq!(serde_json::to_value(&w).unwrap(), before);
    }

    #[test]
    fn model_and_effort_are_turn_options_within_the_same_profile() {
        for kernel in ["codex", "pi", "claude", "custom", "qoder"] {
            let mut w = configured_workspace();
            let aid = w.main.clone();
            let a = w.member_mut(&aid).unwrap();
            a.settings.kernel = kernel.into();
            let old = a.settings.clone();
            let session = a.session.clone();
            a.enqueue("wait".into(), "original".into(), "original".into(), "user", String::new(), None);
            let mut next = old.clone();
            match kernel {
                "codex" => next.codex_model = "new".into(),
                "pi" | "claude" => next.model = "new".into(),
                _ => next.acp_model = "new".into(),
            }
            w.switch_engine(&aid, &old, next.clone()).unwrap();
            let restored: Workspace = serde_json::from_value(json!(w)).unwrap();
            let a = &restored.members[&aid];
            assert_eq!(a.session, session);
            assert_eq!(a.queue.len(), 1);
            assert!(a.engine_for(a.queue.first()).0 == &old);
            assert!(a.settings == next);
            let mut changed = next.clone();
            match kernel {
                "codex" => changed.codex_path.push_str("-other"),
                "pi" => changed.provider = "openai".into(),
                "custom" => changed.acp_args.push("--other".into()),
                _ => changed.workspace.push_str("-other"),
            }
            assert!(!same_engine(&next, &changed));
        }
    }

    #[test]
    fn changing_provider_clears_only_the_stale_key_error() {
        let mut w = configured_workspace();
        let id = w.main.clone();
        let a = w.members.get_mut(&id).unwrap();
        a.settings.provider = "openai".into();
        a.status = "error".into();
        a.error = "OpenAI API error (401): invalid_api_key".into();
        let old = a.settings.clone();
        let effort = Settings { thinking_effort: "high".into(), ..old.clone() };
        w.switch_engine(&id, &old, effort.clone()).unwrap();
        assert_eq!(w.members[&id].status, "error");
        let next = Settings { provider: "openai-codex".into(), ..effort.clone() };
        w.switch_engine(&id, &effort, next.clone()).unwrap();
        assert_eq!(w.members[&id].status, "idle");
        assert!(w.members[&id].error.is_empty());
        let a = w.members.get_mut(&id).unwrap();
        a.status = "error".into();
        a.error = "timeout".into();
        w.switch_engine(&id, &next, old).unwrap();
        assert_eq!(w.members[&id].error, "timeout");
    }
    #[test]
    fn existing_task_keeps_its_engine_and_session_for_revisions_after_restart() {
        let mut w = configured_workspace();
        let owner = w.main.clone();
        let worker = create(&mut w, &owner, "阿青", "codex");
        let task = assign(&mut w, &owner, &worker);
        let before = serde_json::to_value(&w.tasks).unwrap();
        let a = &w.members[&task];
        let old = a.settings.clone();
        let session = a.session.clone();
        let next = Settings { kernel: "pi".into(), ..old.clone() };
        w.switch_engine(&worker, &old, next).unwrap();
        assert_eq!(serde_json::to_value(&w.tasks).unwrap(), before);
        let mut w: Workspace = serde_json::from_slice(&serde_json::to_vec(&w).unwrap()).unwrap();
        let binding = |w: &Workspace| {
            let a = &w.members[&task];
            let q = a.queue.iter().find(|q| q.assignment.as_deref() == Some(&task)).unwrap();
            let (settings, bound) = a.engine_for(Some(q));
            (settings.kernel.clone(), bound.to_owned())
        };
        assert_eq!(binding(&w), ("codex".into(), session.clone()));
        w.chat(&worker, id(), "更新要求".into(), String::new(), task.clone(), SendMode::Steer).unwrap();
        assert_eq!(binding(&w), ("codex".into(), session));
        assert_eq!(w.members[&worker].settings.kernel, "pi");
    }

    fn begin(w: &mut Workspace, aid: &str) -> Input {
        let q = w
            .members
            .get_mut(aid)
            .unwrap()
            .queue
            .iter_mut()
            .find(|q| q.status == "queued")
            .unwrap();
        q.status = "sending".into();
        let q = q.clone();
        if let Some(ref id) = q.assignment {
            let t = w.tasks.iter_mut().find(|t| t.id == *id).unwrap();
            t.turn = q.id.clone();
            t.status = "running".into()
        }
        q
    }
    #[test]
    fn resume_stopped_message_queues_a_quoted_continuation_once() {
        let mut w = configured_workspace();
        let aid = w.main.clone();
        w.chat(&aid, "original".into(), "整理报告".into(), String::new(), String::new(), SendMode::Queue).unwrap();
        let turn = begin(&mut w, &aid);
        w.finish(&aid, &turn, "", "cancelled", "执行已停止");
        w.resume_message(&aid, "original").unwrap();
        w.resume_message(&aid, "original").unwrap();
        let member = w.member(&aid).unwrap();
        assert_eq!(member.queue.len(), 1);
        assert_ne!(member.queue[0].id, turn.id);
        assert!(member.queue[0].text.contains("引用消息 [original]"));
        assert!(member.queue[0].text.contains("避免重复已完成的操作"));
        let original = member.messages.iter().find(|m| m.id == "original").unwrap();
        assert_eq!(original.status, "cancelled");
        assert_eq!(original.status_detail, "执行已停止，已继续");
        assert!(member.messages.iter().any(|m| m.reply_to == "original"));
    }

    #[test]
    fn resume_stopped_message_keeps_saved_guidance_and_ignores_queue_cancellation() {
        let mut w = configured_workspace();
        let aid = w.main.clone();
        w.chat(&aid, "original".into(), "整理报告".into(), String::new(), String::new(), SendMode::Queue).unwrap();
        let turn = begin(&mut w, &aid);
        w.chat(&aid, "guidance".into(), "加上测试结果".into(), String::new(), String::new(), SendMode::Steer).unwrap();
        w.finish(&aid, &turn, "", "cancelled", "执行已停止");
        assert_eq!(w.member(&aid).unwrap().queue[0].status, "paused");
        w.resume_message(&aid, "original").unwrap();
        w.resume_message(&aid, "original").unwrap();
        let member = w.member(&aid).unwrap();
        assert_eq!(member.queue.len(), 1);
        assert_eq!(member.queue[0].id, "guidance");
        assert_eq!(member.queue[0].status, "queued");
        assert!(member.queue[0].text.contains("加上测试结果"));
        let mut w = configured_workspace();
        let aid = w.main.clone();
        w.chat(&aid, "queued".into(), "没有发送".into(), String::new(), String::new(), SendMode::Queue).unwrap();
        let turn = w.member(&aid).unwrap().queue[0].clone();
        w.finish(&aid, &turn, "", "cancelled", "用户取消排队输入");
        w.resume_message(&aid, "queued").unwrap();
        assert!(w.member(&aid).unwrap().queue.is_empty());
    }

    #[test]
    fn ordinary_chat_does_not_answer_a_lone_background_question() {
        for mode in [SendMode::Steer, SendMode::Queue] {
            let mut w = configured_workspace();
            let owner = w.main.clone();
            let tid = assign(&mut w, &owner, &owner);
            let question = w.task_ask(&tid, &json!({"question":"LRU or LFU?"})).unwrap();
            let quote = format!("question:{}", text(&question, "approval_id"));
            w.chat(&owner, id(), "翻译论文".into(), String::new(), String::new(), mode).unwrap();
            assert_eq!(w.members[&owner].queue.last().unwrap().text, "翻译论文");
            assert_eq!(w.members[&tid].approvals[0].status, "pending");
            assert!(!w.members[&tid].queue.iter().any(|q| q.text.contains("翻译论文")));
            w.chat(&owner, id(), "LRU".into(), quote, String::new(), mode).unwrap();
            assert_eq!(w.members[&tid].approvals[0].answer, "LRU");
        }
    }

    #[test]
    fn stopping_waiting_handoff_reports_only_to_assignee() {
        let mut w = configured_workspace();
        let from = w.main.clone();
        let to = create(&mut w, &from, "接手方", "pi");
        let dir = tempfile::tempdir().unwrap();
        let task = w.assign(
            &from,
            &json!({"title":"独立事项","goal":"检查","target_id":to,"handoff":true}),
            false,
            false,
            dir.path(),
        ).unwrap();
        let tid = text(&task, "id");
        let turn = begin(&mut w, &tid);
        let child = assign(&mut w, &tid, &to);
        w.finish(&tid, &turn, "等待子任务", "review", "");
        assert_eq!(w.tasks.iter().find(|t| t.id == tid).unwrap().status, "waiting");
        w.stop_task_tree(&to, &tid, true, true).unwrap();
        for id in [&tid, &child] {
            assert_eq!(w.tasks.iter().find(|t| &t.id == id).unwrap().status, "cancelled");
        }
        assert!(w.members[&from].queue.is_empty());
        let notice = w.members[&to].messages.last().unwrap();
        assert_eq!(notice.related_task_id, tid);
        assert!(notice.text.contains("事项已取消"));
    }

    #[test]
    fn paused_ui_submission_keeps_its_control_but_not_its_payload() {
        let mut w = configured_workspace();
        let aid = w.main.clone();
        w.chat(&aid, id(), "继续".into(), String::new(), String::new(), SendMode::Steer).unwrap();
        let turn = begin(&mut w, &aid);
        w.chat(&aid, "ui-event-1".into(), "内部数据".into(), String::new(), String::new(), SendMode::Steer).unwrap();
        w.finish(&aid, &turn, "", "cancelled", "");
        let snapshot = w.view(&aid).unwrap();
        let control = snapshot.messages.iter().find(|m| m.id == "ui-event-1").unwrap();
        assert_eq!(control.status, "paused");
        assert!(control.text.is_empty());
        assert!(w.members[&aid].queue[0].text.contains("内部数据"));
    }

    #[test]
    fn task_submission_reaches_engine_without_changing_public_goal() {
        let mut w = configured_workspace();
        let owner = w.main.clone();
        let worker = create(&mut w, &owner, "阿青", "pi");
        let tid = assign(&mut w, &owner, &worker);
        let goal = w.tasks[0].goal.clone();
        w.chat(&worker, "ui-event-2".into(), "内部数据".into(), String::new(), tid, SendMode::Steer).unwrap();
        assert_eq!(w.tasks[0].goal, goal);
        let executor = w.executor(&w.tasks[0]);
        assert!(w.members[executor].queue.iter().any(|q| q.id == "ui-event-2" && q.text.contains("内部数据")));
        assert!(w.search("内部数据").is_empty());
    }

    #[test]
    fn failure_detail_stays_with_its_turn() {
        let mut w = configured_workspace();
        let aid = w.main.clone();
        for (mid, status, reason) in [("one", "failed", "连接超时"), ("two", "review", "")] {
            w.chat(&aid, mid.into(), "你好".into(), String::new(), String::new(), SendMode::Steer).unwrap();
            let input = begin(&mut w, &aid);
            w.finish(&aid, &input, "回复", status, reason);
        }
        let a = &w.members[&aid];
        assert!(a.error.is_empty());
        for mid in ["one", "reply:one", "two", "reply:two"] {
            let m = a.messages.iter().find(|m| m.id == mid).unwrap();
            assert_eq!(m.status_detail, if mid.ends_with("one") { "连接超时" } else { "" });
        }
    }

    #[test]
    fn background_tasks_keep_sibling_conversations_and_permissions_separate() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        let project = std::env::current_dir().unwrap();
        let owner = w.member_mut(&main).unwrap();
        owner.settings.workspace = project.to_str().unwrap().into();
        owner.permission = Permission::Full;
        owner.effective_permission = Some(Permission::Ask);
        let args = json!({"title":"核验", "goal":"原始要求"});
        let first = text(&w.assign(&main, &args, false, false, &project).unwrap(), "id");
        let second = text(&w.assign(&main, &args, false, false, &project).unwrap(), "id");
        assert_ne!(w.members[&first].session, w.members[&second].session);
        let overview = w.view(&main).unwrap();
        assert_eq!(overview.agents.len(), 1);
        assert_eq!((overview.running_session_count, overview.queued_session_count), (0, 2));
        assert_eq!(overview.tasks[0].permission_ceiling, "ask");

        let first_input = begin(&mut w, &first);
        let _second_input = begin(&mut w, &second);
        w.member_mut(&first).unwrap().in_flight = true;
        let sibling = w.member_mut(&second).unwrap();
        sibling.in_flight = true;
        sibling.approvals.push(Approval {
            id: id(), task_id: second.clone(), status: "pending".into(), ..Default::default()
        });
        let overview = w.view(&main).unwrap();
        assert_eq!((overview.running_session_count, overview.approval_session_count), (1, 1));
        assert_eq!(overview.approvals.len(), 1);
        let attention = w.attention();
        assert_eq!(attention.len(), 1);
        assert_eq!(attention[0].agent_id, main);
        assert_eq!(attention[0].id, overview.approvals[0].id);
        assert_eq!(attention[0].task_id, second);
        assert_eq!(w.view(&first).unwrap().tasks.len(), 1);
        let follow = json!({"id":second,"goal":"更新要求"});
        assert!(w.assign(&first, &follow, true, false, &project).is_err());
        w.assign(&main, &follow, true, true, &project).unwrap();
        assert_eq!(w.members[&first].queue.len(), 1);
        assert_eq!(w.members[&second].queue.len(), 2);

        let child = text(&w.assign(&first, &args, false, false, &project).unwrap(), "id");
        let child_input = begin(&mut w, &child);
        w.finish(&first, &first_input, "", "review", "");
        w.finish(&child, &child_input, "子任务完成", "review", "");
        assert!(w.members[&main].queue.is_empty());
        assert_eq!(w.members[&first].queue[0].assignment.as_deref(), Some(first.as_str()));
        assert!(w.members[&first].queue[0].text.contains("子任务完成"));
    }

    #[test]
    fn blank_workspace_waits_for_a_named_connection() {
        let mut w = Workspace::new(std::path::Path::new("/tmp"));
        let main = w.main.clone();
        let s = w.view(&main).unwrap();
        assert_eq!(s.setup, "new");
        assert_eq!(s.settings.name, "");
        assert_eq!(s.settings.kernel, "");
        assert!(
            w.chat(&main, id(), "你好".into(), "".into(), "".into(), SendMode::Steer)
                .is_err()
        );
        assert!(w.members[&main].queue.is_empty());
    }

    #[test]
    fn old_workspace_waits_per_agent_and_preserves_queued_tasks_on_restart() {
        let mut w = configured_workspace();
        let owner = w.main.clone();
        let worker = create(&mut w, &owner, "执行", "codex");
        let other = create(&mut w, &owner, "审阅", "claude");
        let task = assign(&mut w, &owner, &worker);
        let queued_id = w.members[&task].queue[0].id.clone();
        let m = w.members.get_mut(&worker).unwrap();
        m.settings.kernel = "wuu".into();
        m.memories.push(Memory {
            id: "pref".into(),
            ..Default::default()
        });
        let session = m.session.clone();
        w.members.get_mut(&owner).unwrap().settings.kernel = "wuu".into();
        for _ in 0..2 {
            w = serde_json::from_str(&serde_json::to_string(&w).unwrap()).unwrap();
            w.recover();
            assert_eq!(w.view(&owner).unwrap().setup, "migration");
            assert_eq!(w.view(&other).unwrap().setup, "ready");
            let s = w.view(&worker).unwrap();
            assert_eq!(s.setup, "migration");
            assert_eq!(s.settings.name, "执行");
            assert_eq!(s.pi_session, session);
            assert_eq!(s.memories[0].id, "pref");
            assert_eq!(s.tasks[0].id, task);
            assert_eq!(w.members[&task].messages[0].id, queued_id);
            assert_eq!(w.members[&task].queue[0].status, "queued");
        }
    }

    #[test]
    fn nested_reports_follow_direct_delegation_and_wait_for_children() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        let design = create(&mut w, &main, "设计", "pi");
        let dev = create(&mut w, &design, "开发", "codex");
        let parent = assign(&mut w, &main, &design);
        let first = begin(&mut w, &parent);
        let child = assign(&mut w, &parent, &dev);
        assert!(
            w.assign(
                &parent,
                &json!({"title":"循环","goal":"返回","target_id":main}),
                false,
                false,
                std::path::Path::new("/tmp"),
            )
            .is_err()
        );
        w.finish(&parent, &first, "已交给开发", "review", "");
        assert_eq!(
            w.tasks.iter().find(|t| t.id == parent).unwrap().status,
            "waiting"
        );
        assert!(w.members[&main].queue.is_empty());
        let work = begin(&mut w, &child);
        w.finish(&child, &work, "测试通过", "review", "");
        let check = begin(&mut w, &parent);
        assert_eq!(check.assignment.as_deref(), Some(parent.as_str()));
        assert!(check.text.contains(&work.id));
        w.tasks.iter_mut().find(|t| t.id == child).unwrap().status = "completed".into();
        w.finish(&parent, &check, "已核对结果", "review", "");
        assert_eq!(w.members[&main].queue.len(), 1);
        let report = w.members[&main].messages.last().unwrap();
        assert!(report.text.is_empty());
        assert!(w.members[&main].queue[0].text.contains("已核对结果"));
        assert_eq!(report.related_agent_id, design);
        assert_eq!(report.related_task_id, parent);
    }
    #[test]
    fn stopping_a_waiting_task_keeps_its_child_running_and_preserves_the_late_report() {
        let mut w = configured_workspace();
        let owner = w.main.clone();
        let parent_worker = create(&mut w, &owner, "协调", "pi");
        let child_worker = create(&mut w, &owner, "执行", "pi");
        let parent = assign(&mut w, &owner, &parent_worker);
        let first = begin(&mut w, &parent);
        let child = assign(&mut w, &parent, &child_worker);
        let child_input = begin(&mut w, &child);
        w.finish(&parent, &first, "已委派", "review", "");
        assert_eq!(w.tasks[0].status, "waiting");
        assert!(w.members[&parent].queue.is_empty());

        assert!(w.stop_task(&owner, &parent, true).unwrap().is_none());
        assert!(w.stop_task(&owner, &parent, true).unwrap().is_none());
        assert_eq!(w.tasks[0].status, "cancelled");
        assert_eq!(w.tasks[1].status, "running");
        assert!(w.members[&child].sending());
        assert_eq!(w.members[&owner].queue.len(), 1);
        assert!(w.members[&owner].queue[0].text.contains("事项已取消"));

        w.finish(&child, &child_input, "完整结果", "review", "");
        assert_eq!(w.tasks[0].status, "cancelled");
        assert_eq!(w.tasks[1].result, "完整结果");
        assert!(w.members[&parent].queue.is_empty());
        let receipt = w.members[&parent].messages.last().unwrap();
        assert_eq!(receipt.related_task_id, child);
        assert!(receipt.text.is_empty());
    }

    #[test]
    fn automatic_report_after_user_followup_inherits_worker_and_task_limits() {
        let project = std::env::current_dir().unwrap();
        for (parent_mode, worker_mode) in [
            (Permission::Ask, Permission::Ask),
            (Permission::Full, Permission::Ask),
            (Permission::Full, Permission::Full),
        ] {
            let mut w = configured_workspace();
            let owner = w.main.clone();
            let parent = w.member_mut(&owner).unwrap();
            parent.settings.workspace = project.to_str().unwrap().into();
            parent.permission = Permission::Full;
            parent.effective_permission = Some(parent_mode);
            let spawned = w.assign(
                &owner, &json!({"title":"核验","goal":"读文件"}), false, false, &project
            ).unwrap();
            let tid = text(&spawned, "id");
            let original = begin(&mut w, &tid);
            w.assign(&owner, &json!({"id":tid,"goal":"补充文件名"}), true, true, &project).unwrap();
            w.finish(&tid, &original, "旧版", "review", "");
            assert!(w.members[&owner].queue.is_empty());

            let revised = begin(&mut w, &tid);
            assert!(revised.permission_cap.is_none());
            w.member_mut(&tid).unwrap().effective_permission = Some(worker_mode);
            w.finish(&tid, &revised, "完成", "review", "");
            let report = &w.members[&owner].queue[0];
            assert!(report.assignment.is_none());
            assert!(report.text.contains(&revised.id));
            assert!(report.permission_cap == Some(worker_mode.min(parent_mode)));
        }
    }

    #[test]
    fn user_supplement_invalidates_old_run_and_stale_review() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        let dev = create(&mut w, &main, "执行", "pi");
        let task = assign(&mut w, &main, &dev);
        let first = begin(&mut w, &task);
        w.chat(
            &dev,
            "new".into(),
            "加上一项校验".into(),
            String::new(),
            task.clone(),
            SendMode::Steer,
        )
        .unwrap();
        w.finish(&task, &first, "第一版", "review", "");
        assert!(w.members[&main].queue.is_empty());
        let second = begin(&mut w, &task);
        assert_eq!(second.revision, 2);
        w.finish(&task, &second, "第二版", "review", "");
        let t = w.tasks.iter().find(|t| t.id == task).unwrap();
        assert_eq!(t.result, "第二版");
        assert!(t.trace.contains("第一版"));
        let stale = json!({"id":t.id,"requirements_revision":1,"worker_request_id":first.id,"summary":"验收","accept":true,"evidence":["第二版报告"]});
        assert!(super::super::review(&stale, t).is_err());
        let mut ok = stale;
        ok["requirements_revision"] = json!(t.revision);
        ok["worker_request_id"] = json!(t.turn);
        assert_eq!(super::super::review(&ok, t).unwrap()["decision"], "accept");
    }
    #[test]
    fn nested_crash_keeps_child_reports_from_restarting_the_interrupted_parent() {
        let mut w = configured_workspace();
        let owner = w.main.clone();
        let parent_agent = create(&mut w, &owner, "父", "pi");
        let child_agent = create(&mut w, &owner, "子", "pi");
        let parent = assign(&mut w, &owner, &parent_agent);
        let original = begin(&mut w, &parent);
        let child = assign(&mut w, &parent, &child_agent);
        begin(&mut w, &child);
        w.member_mut(&parent).unwrap().enqueue(
            "older-report".into(), "审阅".into(), "子报告".into(), "agent", String::new(), Some(parent.clone()));
        w.member_mut(&parent).unwrap().queue.last_mut().unwrap().revision = original.revision;
        w.recover();
        w.recover();
        for tid in [&parent, &child] {
            assert_eq!(w.tasks.iter().find(|t| &t.id == tid).unwrap().status, "unknown");
        }
        assert!(w.members[&parent].queue.is_empty());
        assert!(w.members[&child].queue.is_empty());
        assert_eq!(w.members[&parent].messages.iter().find(|m| m.id == "older-report").unwrap().status, "interrupted");
    }
    #[test]
    fn crash_reserves_project_until_review_and_does_not_requeue_input() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        let dev = create(&mut w, &main, "开发", "codex");
        // Recovery canonicalizes a real project. The current drive need not
        // have a /tmp directory on Windows.
        let project = tempfile::tempdir().unwrap();
        for a in w.members.values_mut() {
            a.settings.workspace = project.path().to_string_lossy().into_owned();
        }
        w.chat(
            &dev,
            "write".into(),
            "修改".into(),
            String::new(),
            String::new(),
            SendMode::Steer,
        )
        .unwrap();
        begin(&mut w, &dev);
        w.recover();
        assert!(w.members[&dev].queue.is_empty());
        assert!(w.pending_directory_review(&dev).unwrap().contains("write"));
        assert!(w.pending_directory_review(&main).is_none());
        let a = &w.members[&dev];
        assert_eq!(a.messages.last().unwrap().status, "interrupted");
    }
    #[test]
    fn model_dtos_exclude_ui_previews_and_internal_task_fields() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        let other = create(&mut w, &main, "旁观者", "pi");
        w.member_mut(&other).unwrap().messages.push(Message {
            id: "secret-1".into(),
            role: "user".into(),
            text: "TOP_SECRET_CHAT".into(),
            status: "queued".into(),
            ..Default::default()
        });
        let view = w.view(&main).unwrap();
        let agents: Vec<ModelAgent> = view.agents.iter().map(ModelAgent::from).collect();
        let serialized = json!(agents);
        for item in serialized.as_array().unwrap() {
            let obj = item.as_object().unwrap();
            let mut keys: Vec<_> = obj.keys().cloned().collect();
            keys.sort();
            assert_eq!(keys, vec!["duty", "id", "kernel", "name"]);
        }
        assert!(!serialized.to_string().contains("TOP_SECRET_CHAT"));

        let tid = assign(&mut w, &main, &other);
        let task = w.view(&other).unwrap().tasks.into_iter().find(|t| t.id == tid).unwrap();
        let model_task = json!(ModelTask::from(&task));
        let obj = model_task.as_object().unwrap();
        for forbidden in ["cwd", "session", "trace", "permission_ceiling"] {
            assert!(!obj.contains_key(forbidden), "unexpected field {forbidden}");
        }
    }
    #[test]
    fn delivered_excludes_in_flight_superseded_and_skipped_messages() {
        for status in ["queued", "sending", "streaming", "superseded", "skipped", "cancelled", "paused", "failed"] {
            let m = Message { status: status.into(), ..Default::default() };
            assert!(!guidance::delivered(&m), "status {status} must not be delivered");
        }
        for status in ["", "sent", "guided"] {
            let m = Message { status: status.into(), ..Default::default() };
            assert!(guidance::delivered(&m), "status {status} should be delivered");
        }
    }
    #[test]
    fn review_stage_delegation_does_not_hijack_private_chat_into_supplement() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        let dev = create(&mut w, &main, "执行", "pi");
        let task = assign(&mut w, &main, &dev);
        let run = begin(&mut w, &task);
        w.finish(&task, &run, "已完成", "review", "");
        let main_len_before = w.members[&main].messages.len();
        w.chat(
            &dev,
            "private-chat".into(),
            "私聊内容".into(),
            String::new(),
            String::new(),
            SendMode::Steer,
        )
        .unwrap();
        assert_eq!(w.members[&main].messages.len(), main_len_before);
        assert!(w.members[&main].messages.iter().all(|m| !m.text.contains("私聊内容")));
        assert_eq!(w.tasks.iter().find(|t| t.id == task).unwrap().revision, 1);
    }
    #[test]
    fn background_agent_create_inherits_owner_workspace_not_worktree() {
        let mut w = configured_workspace();
        let owner = w.main.clone();
        let owner_ws = std::env::temp_dir().to_string_lossy().into_owned();
        w.member_mut(&owner).unwrap().settings.workspace = owner_ws.clone();
        let spawned = w.assign(&owner, &json!({"title":"后台","goal":"任务"}), false, true, std::path::Path::new(&owner_ws)).unwrap();
        let bg_id = text(&spawned, "id");
        w.member_mut(&bg_id).unwrap().settings.workspace = "/tmp/worktree-ephemeral".into();
        let created = w.create(&bg_id, &json!({"name":"新助手"})).unwrap();
        let new_id = text(&created, "id");
        assert_eq!(w.members[&new_id].settings.workspace, owner_ws);
    }

    #[test]
    fn pr4_covers_parallel_cross_agent_tasks_config_handoff_cascade_stop_and_continue_warnings() {
        let dir = tempfile::tempdir().unwrap();
        let proj_a = dir.path().join("proj-a");
        let proj_b = dir.path().join("proj-b");
        fs::create_dir_all(&proj_a).unwrap();
        fs::create_dir_all(&proj_b).unwrap();

        let mut w = Workspace::new(dir.path());
        let star = w.main.clone();
        w.member_mut(&star).unwrap().settings.name = "小星".into();
        w.member_mut(&star).unwrap().settings.kernel = "pi".into();
        w.member_mut(&star).unwrap().permission = Permission::Full;
        w.member_mut(&star).unwrap().effective_permission = Some(Permission::Full);

        let mush = create(&mut w, &star, "Mushroom", "codex");
        w.member_mut(&mush).unwrap().permission = Permission::Full;

        // 1. Two parallel cross-Agent tasks to Mushroom run in independent sessions without touching Mushroom's main chat
        let t1 = w
            .assign(
                &star,
                &json!({
                    "target_id": "Mushroom",
                    "title": "受限排查",
                    "goal": "排查性能问题",
                    "model": "o3-mini",
                    "permission": "ask",
                    "cwd": proj_a.to_string_lossy(),
                }),
                false,
                false,
                dir.path(),
            )
            .unwrap();
        let t2 = w
            .assign(
                &star,
                &json!({
                    "target_id": "Mushroom",
                    "title": "前端改版",
                    "goal": "优化样式",
                    "cwd": proj_b.to_string_lossy(),
                }),
                false,
                false,
                dir.path(),
            )
            .unwrap();
        let tid1 = text(&t1, "id");
        let tid2 = text(&t2, "id");
        assert_ne!(t1["session_id"], t2["session_id"]);
        assert!(w.members[&mush].queue.is_empty());
        assert_eq!(w.members[&tid1].settings.codex_model, "o3-mini");
        assert_eq!(w.members[&tid1].permission, Permission::Ask);
        assert_eq!(t1["permission"], "ask");

        // 2. Ask-capped caller cannot escalate a child task to full permission
        let err = w
            .assign(
                &tid1,
                &json!({"title": "越权写入", "goal": "修改配置", "permission": "full"}),
                false,
                false,
                dir.path(),
            )
            .unwrap_err();
        assert!(err.contains("无权"), "{err}");

        // 3. Handoff task completes independently without reporting back to requester's queue
        let ho = w
            .assign(
                &star,
                &json!({
                    "target_id": mush,
                    "title": "独立优化",
                    "goal": "完成后直接汇报给用户",
                    "handoff": true,
                }),
                false,
                false,
                dir.path(),
            )
            .unwrap();
        let ho_id = text(&ho, "id");
        assert_eq!(ho["handoff"], true);
        let ho_turn = begin(&mut w, &ho_id);
        let star_q_before = w.members[&star].queue.len();
        w.finish(&ho_id, &ho_turn, "已独立完成优化", "review", "");
        assert_eq!(w.tasks.iter().find(|t| t.id == ho_id).unwrap().status, "completed");
        assert_eq!(w.members[&star].queue.len(), star_q_before);
        assert!(w.members[&mush].messages.last().unwrap().text.contains("独立移交任务"));

        // 4. Cascade stop recursively cancels parent + child + grandchild
        let p_turn = begin(&mut w, &tid2);
        let c1 = assign(&mut w, &tid2, &mush);
        let c1_turn = begin(&mut w, &c1);
        let gc1 = assign(&mut w, &c1, &mush);
        let _ = (p_turn, c1_turn);
        let (actives, report) = w.stop_task_tree(&star, &tid2, false, true).unwrap();
        assert_eq!(report["cascade"], true);
        assert_eq!(report["total"], 3);
        assert_eq!(actives.len(), 2); // tid2 + c1 were active
        assert_eq!(w.tasks.iter().find(|t| t.id == gc1).unwrap().status, "cancelled");

        // 5. Continue finished task preserves original_goal & warns if cwd was removed
        fs::remove_dir_all(&proj_a).unwrap();
        w.tasks.iter_mut().find(|t| t.id == tid1).unwrap().status = "completed".into();
        let cont = w
            .assign(
                &star,
                &json!({"id": tid1, "goal": "补充第二轮排查"}),
                true,
                false,
                dir.path(),
            )
            .unwrap();
        let t1_after = w.tasks.iter().find(|t| t.id == tid1).unwrap();
        assert_eq!(t1_after.original_goal, "排查性能问题");
        assert!(t1_after.trace.contains("排查性能问题"));
        assert!(cont["warnings"].as_array().unwrap().iter().any(|v| v.as_str().unwrap_or("").contains("原工作目录已不存在")));
    }
}
