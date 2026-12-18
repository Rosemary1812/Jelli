use super::*;
use std::collections::BTreeMap;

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

#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    #[default]
    Ask,
    Auto,
    Full,
}
impl Permission {
    pub fn label(self) -> &'static str {
        match self { Self::Ask => "ask", Self::Auto => "auto", Self::Full => "full" }
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct EngineBinding {
    pub settings: Settings,
    pub session: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Input {
    #[serde(default)]
    pub standalone: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub parent: String,
    #[serde(default)]
    pub require_resume: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub joined: Vec<String>,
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
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Member {
    #[serde(default)]
    pub mascot: String,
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
    pub error: String,
    pub messages: Vec<Message>,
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
    pub fn set_appearance(&mut self, args: &Value) -> Result<(), String> {
        let mascot = required(args, "mascot")?;
        let tint = required(args, "tint")?;
        if !matches!(mascot.as_str(), "octopus" | "moon" | "bell" | "ribbon" | "ray" | "star")
            || tint.len() != 9 || !tint.starts_with('#')
            || !tint[1..].bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("无效的助手形象或颜色".into());
        }
        self.mascot = mascot;
        self.tint = tint;
        Ok(())
    }

    pub fn new(settings: Settings) -> Self {
        Self {
            id: id(),
            mascot: String::new(),
            tint: String::new(),
            owner_id: String::new(),
            worktree: None,
            in_flight: false,
            settings,
            permission: Permission::Ask,
            effective_permission: None,
            permission_detail: String::new(),
            session: id(),
            status: "idle".into(),
            activity: String::new(),
            error: String::new(),
            messages: vec![],
            usage: Default::default(),
            memories: vec![],
            memory_records: vec![],
            routines: vec![],
            queue: vec![],
            task_engines: BTreeMap::new(),
            approvals: vec![],
        }
    }
    pub fn start_session(&mut self, outstanding: Vec<Value>) {
        // Engine switches continue the same conversation under a new session.
        let previous = std::mem::replace(&mut self.session, id());
        for routine in &mut self.routines {
            if routine.plan.target_id == previous {
                routine.plan.target_id.clone_from(&self.session);
            }
        }
        let context = self.chat_messages().rev().filter(|m| !chat_text(m).is_empty() && guidance::delivered(m)).take(24).collect::<Vec<_>>();
        let context = context
            .into_iter()
            .rev()
            .map(|m| format!("{}: {}", m.role, m.text))
            .collect::<Vec<_>>()
            .join("\n");
        if !context.is_empty() || !outstanding.is_empty() {
            let handoff = Input {
                standalone: false,
                require_resume: false,
                parent: String::new(),
                joined: vec![],
                id: id(),
                text: format!(
                    "内核交接历史（供衔接上下文，已完成的动作无需重复）：\n{context}\n未完成事项：{}" ,json!(outstanding)
                ),
                assignment: None,
                engine: None,
                permission_cap: None,
                status: "handoff".into(),
                revision: 0,
            };
            self.queue.retain(|q| q.status != "handoff");
            self.queue.insert(0, handoff);
        }
    }
    pub fn identity(&self) -> &str {
        if self.owner_id.is_empty() { &self.id } else { &self.owner_id }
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
        self.messages.iter().skip(offset).filter(|m| {
            !m.id.starts_with("routine:") && (m.role != "user" || !m.id.starts_with("ui-event-")
                || matches!(m.status.as_str(), "paused" | "unconfirmed" | "failed" | "interrupted"))
        })
    }
    pub fn summary(&self) -> Agent {
        Agent {
            mascot: self.mascot.clone(),
            tint: self.tint.clone(),
            last_message: self.chat_messages().rev()
                .map(chat_text).find(|text| !text.trim().is_empty())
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
            if retire && let Some(m) = self.messages.iter_mut().find(|m| m.id == q.id) {
                m.status = "interrupted".into();
            }
            !retire
        });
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
            standalone: false,
            require_resume: false,
            parent: String::new(),
            joined: vec![],
            id: mid,
            text: body,
            status: "queued".into(),
            assignment,
            engine: None,
            permission_cap: None,
            revision: 0,
        });
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Workspace {
    #[serde(default)]
    pub receipts: BTreeMap<String,Value>,
    pub sequence: u32,
    pub main: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub local_engines: Vec<crate::local_settings::AcpProfile>,
    pub members: BTreeMap<String, Member>,
    pub tasks: Vec<Task>,
    #[serde(default)]
    pub uncertain_dirs: BTreeMap<PathBuf, String>,
}
impl Workspace {
    pub fn new(root: &std::path::Path) -> Self {
        let main = Member::new(Settings {
            duty: String::new(),
            workspace: root.join("workspace").to_string_lossy().into_owned(),
            pi_path: std::env::var("PERSONAL_PI").unwrap_or_else(|_| "pi".into()),
            codex_path: std::env::var("PERSONAL_CODEX").unwrap_or_else(|_| "codex".into()),
            ..Default::default()
        });
        Self {
            receipts: Default::default(),
            local_engines: vec![],
            sequence: 0,
            main: main.id.clone(),
            members: BTreeMap::from([(main.id.clone(), main)]),
            tasks: vec![],
            uncertain_dirs: Default::default(),
        }
    }
    pub fn writer_blocked(&self, aid: &str) -> Option<String> {
        let a = &self.members[aid];
        let (next, _) = a.engine_for(a.queue.iter().find(|q| q.status == "queued"));
        if matches!(next.kernel.as_str(), "" | "pi") {
            return None;
        }
        let workspace = |settings: &Settings| fs::canonicalize(&settings.workspace)
            .unwrap_or_else(|_| PathBuf::from(&settings.workspace));
        let dir = workspace(next);
        let overlaps = |other: &std::path::Path| dir.starts_with(other) || other.starts_with(&dir);
        if let Some((_, held)) = self.uncertain_dirs.iter().find(|(path, _)| overlaps(path)) {
            return Some(format!("项目有待核查执行（{}），确认后才能继续", held));
        }
        self.members
            .values()
            .find(|other| {
                let (running, _) = other.running_engine();
                other.id != aid && other.sending() && !matches!(running.kernel.as_str(), "" | "pi")
                    && overlaps(&workspace(running))
            })
            .map(|other| format!("等待 {} 释放项目目录", other.settings.name))
    }
    pub fn outstanding(&self, aid: &str) -> Vec<Value> {
        self.tasks.iter().filter(|t| (t.requester_id == aid || t.assignee_id == aid)
            && !matches!(t.status.as_str(), "completed" | "cancelled" | "failed"))
            .map(|t| json!({"id":t.id, "title":t.title, "goal":t.goal, "status":t.status,
                "revision":t.revision, "requester":t.requester_id, "assignee":t.assignee_id})).collect()
    }
    pub fn switch_engine(&mut self, aid: &str, expected: &Settings, settings: Settings) -> Result<(), String> {
        let outstanding = self.outstanding(aid);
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
        a.settings = settings;
        a.start_session(outstanding);
        if !a.queue.iter().any(|q| q.status == "sending") {
            a.effective_permission = None;
            a.permission_detail.clear();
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
            for request in member.approvals.iter().filter(|a| a.status == "pending") {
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
    pub fn view(&self, aid: &str) -> Result<Snapshot, String> {
        let a = self.member(aid)?;
        let contexts = self.members.values().filter(|m| m.id == aid || m.owner_id == aid);
        let mut approvals = Vec::new();
        let (mut running, mut approving, mut queued) = (0, 0, 0);
        for context in contexts {
            if context.approvals.iter().any(|p| p.status == "pending") {
                approving += 1;
            } else if context.in_flight {
                running += 1;
            } else if !context.sending() && context.queue.iter().any(|q| q.status == "queued") {
                queued += 1;
            }
            approvals.extend(context.approvals.iter().cloned());
        }
        let tasks = self.tasks.iter().filter(|t| self.visible_task(t, aid)).cloned().map(|mut t| {
            let executor = &self.members[self.executor(&t)];
            if executor.approvals.iter().any(|p| p.task_id == t.id && p.status == "pending") {
                t.status = "approval".into();
            } else if executor.sending() && executor.queue.iter().any(|q| q.id == t.turn) {
                if executor.status == "stopping" {
                    t.status = "stopping".into();
                } else if t.status == "running" && !executor.in_flight {
                    t.status = "starting".into();
                }
            }
            t
        }).collect();
        Ok(Snapshot {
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
            selected_agent_id: aid.into(),
            agents: self.members.values().filter(|m| m.owner_id.is_empty()).map(Member::summary).collect(),
            settings: a.settings.clone(),
            main_status: a.status.clone(),
            activity: a.activity.clone(),
            error: a.error.clone(),
            pi_session: a.session.clone(),
            messages: a.chat_messages().map(chat_record).collect(),
            received_files: self.delegated_files(aid),
            routines: self.identity_member(aid)?.routines.iter().map(|r| r.view(self.identity_member(aid).unwrap())).collect(),
            tasks,
            approvals,
            memories: a.memories.clone(),
        })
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
        self.insert_agent(member)?;
        self.member_mut(caller)?.link(String::new(), &summary.id, "");
        Ok(json!(summary))
    }
    pub fn insert_agent(&mut self, member: Member) -> Result<(), String> {
        if self.members.values().any(|a| a.owner_id.is_empty() && a.settings.name == member.settings.name) {
            return Err("已有同名 Agent，请选择该身份或使用新名字".into());
        }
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
            let a = self.member_mut(aid)?;
            let active = a.queue.iter().find(|q| matches!(q.status.as_str(), "sending" | "queued") && q.assignment.is_none()
                && !q.id.starts_with("routine:") && a.engine_for(Some(q)).1 == a.session)
                .map(|q| q.id.clone());
            a.enqueue(mid.clone(), body, text, "user", reply, None);
            if let Some(parent) = active {
                let input = a.queue.last_mut().unwrap();
                input.permission_cap = Some(a.permission);
                if mode == SendMode::Steer {
                    input.parent = parent;
                    a.delivery(&mid, "guiding");
                }
            }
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
        let mut superseded = Vec::new();
        member.queue.retain(|q| {
            if q.assignment.as_ref() == Some(&tid) && q.status == "queued" {
                superseded.push(q.id.clone());
                return false;
            }
            true
        });
        for msg in &mut member.messages {
            if superseded.contains(&msg.id) { msg.status = "superseded".into() }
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
        let cap = (!user).then(|| self.members[from].effective_permission.unwrap_or_default());
        let mut task = if resume {
            let idx = self.tasks.iter().position(|t| t.id == text(args, "id") && self.can_direct(t, from, user))
                .ok_or("找不到可继续的事项")?;
            let t = &self.tasks[idx];
            match t.status.as_str() {
                "queued" | "running" | "waiting" => {
                    let tid = t.id.clone();
                    let assignee = t.assignee_id.clone();
                    self.supplement(idx, id(), goal.clone(), goal, String::new(), if user { "user" } else { "agent" }, cap)?;
                    return Ok(json!({"id":tid,"agent_id":assignee,"status":"queued"}));
                }
                "completed" | "review" | "failed" | "cancelled" => t.clone(),
                _ => return Err("请先核查该事项的执行结果".into()),
            }
        } else {
            let to = match args.get("target_id") {
                Some(value) => value.as_str().ok_or("target_id 必须是 Agent ID")?,
                None => &identity,
            };
            self.member(to)?.require_connection()?;
            if !self.members[to].owner_id.is_empty() { return Err("目标必须是 Agent 身份".into()); }
            let parent = if user { None } else {
                self.members[from].queue.iter().find(|q| q.status == "sending")
                    .and_then(|q| q.assignment.clone())
            };
            let mut task = Task {
                id: id(),
                title: required(args, "title")?,
                requester_id: identity.clone(),
                assignee_id: to.to_owned(),
                parent_id: parent.unwrap_or_default(),
                cwd: self.member(to)?.settings.workspace.clone(),
                ..Default::default()
            };
            if to == identity {
                let mut context = Member::new(self.members[&identity].settings.clone());
                context.settings.workspace.clone_from(&self.members[from].running_engine().0.workspace);
                context.id = task.id.clone();
                context.owner_id = identity.clone();
                context.permission = self.members[&identity].permission;
                crate::execution_dir::configure(&mut context, &args["worktree"], root)?;
                task.cwd = context.settings.workspace.clone();
                self.members.insert(context.id.clone(), context);
            } else {
                let mut ancestor = self.tasks.iter().find(|t| t.id == task.parent_id);
                while let Some(p) = ancestor {
                    if p.requester_id == to { return Err("不能向当前事项链上的 Agent 循环派发".into()); }
                    ancestor = self.tasks.iter().find(|t| t.id == p.parent_id);
                }
                if !args["worktree"].is_null() { return Err("只有独立后台任务可以指定工作树".into()); }
            }
            task
        };
        let to = task.assignee_id.clone();
        let target = self.executor(&task).to_owned();
        task.goal = goal.clone();
        task.status = "queued".into();
        task.revision += 1;
        task.result.clear();
        task.review.clear();
        task.error.clear();
        task.turn.clear();
        let mid = id();
        let source = self.member(from)?.settings.name.clone();
        let body = format!(
            "{source} 委派：{}\n{goal}\n事项编号 {}，要求版本 {}。请处理或委派后续工作，将本回合的结果交回委托方。",
            task.title, task.id, task.revision
        );
        if let Some(mode) = cap {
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
        a.queue.last_mut().unwrap().permission_cap = cap;
        a.messages.last_mut().unwrap().related_agent_id = identity;
        self.member_mut(from)?.link(String::new(), &to, &task.id);
        if let Some(t) = self.tasks.iter_mut().find(|t| t.id == task.id) {
            *t = task.clone()
        } else {
            self.tasks.push(task.clone())
        }
        Ok(json!({"id":task.id,"agent_id":to,"status":"queued"}))
    }
    pub fn stop_task(
        &mut self, caller: &str, tid: &str, user: bool,
    ) -> Result<Option<(String, String)>, String> {
        let idx = self.tasks.iter().position(|t| t.id == tid && self.can_direct(t, caller, user))
            .ok_or("找不到相关事项")?;
        let task = &self.tasks[idx];
        let target = self.executor(task).to_owned();
        let worker = self.member(&target)?;
        let inputs: Vec<_> = worker.queue.iter()
            .filter(|q| q.assignment.as_deref() == Some(tid)).cloned().collect();
        if inputs.is_empty() {
            if task.status == "cancelled" { return Ok(None); }
            if task.status != "waiting" { return Err("事项未在执行".into()); }
            // Waiting for a child owns no engine turn to interrupt.
            let cap = task_ceiling(task).min(worker.effective_permission.unwrap_or_default());
            self.tasks[idx].status = "cancelled".into();
            self.tasks[idx].error = "事项已取消".into();
            self.report(idx, cap);
            return Ok(None);
        }
        let mut active = None;
        for q in inputs {
            if q.status == "queued" {
                self.finish(&target, &q, "", "cancelled", "事项已取消");
            } else if q.status == "sending" {
                active = Some((target.clone(), q.id));
            }
        }
        Ok(active)
    }
    pub fn finish(&mut self, aid: &str, q: &Input, reply: &str, status: &str, reason: &str) {
        let a = self.members.get_mut(aid).unwrap();
        let (executed, _) = a.running_engine();
        if status == "unknown" && !matches!(executed.kernel.as_str(), "" | "pi") {
            if let Ok(dir) = fs::canonicalize(&executed.workspace) {
                self.uncertain_dirs.insert(dir, q.id.clone());
            }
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
        for m in a.messages.iter_mut().filter(|m| m.id == q.id || q.joined.contains(&m.id)) {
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
        let streamed = a.messages.iter_mut().find(|m| m.id == output_id);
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
            a.messages.push(Message {
                id: output_id,
                role: "assistant".into(),
                text: reply.into(),
                status: reply_status.into(),
                status_detail: reason.to_owned(),
                at: now(),
                reply_to: a
                    .messages
                    .iter()
                    .find(|m| m.id == q.id)
                    .map(|m| m.reply_to.clone())
                    .unwrap_or_default(),
                related_task_id: q.assignment.clone().unwrap_or_default(),
                ..Default::default()
            });
        }
        for p in &mut a.approvals {
            if p.status == "pending" && !a.queue.iter().any(|q| q.status == "sending") {
                p.status = "expired".into()
            }
        }
        let Some(tid) = &q.assignment else { return };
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
        t.status = status.into();
        t.result = reply.into();
        t.error = reason.into();
        if matches!(status, "failed" | "cancelled" | "unknown") {
            a.retire_task_inputs(tid, t.revision);
        }
        // A user-authored revision may have no input cap. Carry the task ceiling
        // and the worker's confirmed mode onto the automatic report turn.
        let report_permission = q.permission_cap.unwrap_or(Permission::Full)
            .min(task_ceiling(t))
            .min(a.effective_permission.unwrap_or_default());
        self.report(idx, report_permission);
    }
    fn report(&mut self, idx: usize, report_permission: Permission) {
        let t = &self.tasks[idx];
        let tid = &t.id;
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
        recipient.queue.last_mut().unwrap().revision = revision;
        recipient.queue.last_mut().unwrap().permission_cap = Some(report_permission);
        let msg = recipient.messages.last_mut().unwrap();
        msg.related_agent_id = assignee;
        msg.related_task_id = tid.clone();
    }
    pub fn recover(&mut self) {
        for member in self.members.values_mut(){ member.migrate_routines(); }
        // Freeze every interrupted task before generating any child reports. Both
        // sides of a nested delegation may have been running when the daemon died.
        for member in self.members.values() {
            for q in member.queue.iter().filter(|q| q.status == "sending") {
                if let Some(task) = self.tasks.iter_mut().find(|t| Some(&t.id) == q.assignment.as_ref()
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
                if approval.status == "pending" { approval.status = "expired".into(); }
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
        assert_eq!(view.agents[0].last_message, "移交结果：已完成核对");
        assert!(restored.search("内部路由信息").is_empty());
    }

    #[test]
    fn sidebar_preview_skips_empty_streams_and_bounds_unicode() {
        let mut member = Member::new(Settings::default());
        assert_eq!(member.summary().last_message, "");
        member.messages.push(Message { text: "最近\n 回复\t内容".into(), ..Default::default() });
        member.messages.push(Message { text: "  ".into(), status: "streaming".into(), ..Default::default() });
        assert_eq!(member.summary().last_message, "最近 回复 内容");
        member.messages.push(Message { text: "海".repeat(200), ..Default::default() });
        assert_eq!(member.summary().last_message, "海".repeat(180));
    }

    fn configured_workspace() -> Workspace {
        let mut w = Workspace::new(std::path::Path::new("/tmp"));
        let m = w.members.get_mut(&w.main).unwrap();
        m.settings.name = "协调员".into();
        m.settings.kernel = "pi".into();
        w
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
    fn existing_task_keeps_its_engine_and_session_for_revisions_after_restart() {
        let mut w = configured_workspace();
        let owner = w.main.clone();
        let worker = create(&mut w, &owner, "阿青", "codex");
        let task = assign(&mut w, &owner, &worker);
        let before = serde_json::to_value(&w.tasks).unwrap();
        let a = &w.members[&worker];
        let old = a.settings.clone();
        let session = a.session.clone();
        let next = Settings { kernel: "pi".into(), ..old.clone() };
        w.switch_engine(&worker, &old, next).unwrap();
        assert_eq!(serde_json::to_value(&w.tasks).unwrap(), before);
        let mut w: Workspace = serde_json::from_slice(&serde_json::to_vec(&w).unwrap()).unwrap();
        let binding = |w: &Workspace| {
            let a = &w.members[&worker];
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
        let queued_id = w.members[&worker].queue[0].id.clone();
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
            assert_eq!(s.messages[0].id, queued_id);
            assert_eq!(w.members[&worker].queue[0].status, "queued");
        }
    }

    #[test]
    fn nested_reports_follow_direct_delegation_and_wait_for_children() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        let design = create(&mut w, &main, "设计", "pi");
        let dev = create(&mut w, &design, "开发", "codex");
        let parent = assign(&mut w, &main, &design);
        let first = begin(&mut w, &design);
        let child = assign(&mut w, &design, &dev);
        assert!(
            w.assign(
                &design,
                &json!({"title":"循环","goal":"返回","target_id":main}),
                false,
                false,
                std::path::Path::new("/tmp"),
            )
            .is_err()
        );
        w.finish(&design, &first, "已交给开发", "review", "");
        assert_eq!(
            w.tasks.iter().find(|t| t.id == parent).unwrap().status,
            "waiting"
        );
        assert!(w.members[&main].queue.is_empty());
        let work = begin(&mut w, &dev);
        w.finish(&dev, &work, "测试通过", "review", "");
        let check = begin(&mut w, &design);
        assert_eq!(check.assignment.as_deref(), Some(parent.as_str()));
        assert!(check.text.contains(&work.id));
        w.tasks.iter_mut().find(|t| t.id == child).unwrap().status = "completed".into();
        w.finish(&design, &check, "已核对结果", "review", "");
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
        let first = begin(&mut w, &parent_worker);
        let child = assign(&mut w, &parent_worker, &child_worker);
        let child_input = begin(&mut w, &child_worker);
        w.finish(&parent_worker, &first, "已委派", "review", "");
        assert_eq!(w.tasks[0].status, "waiting");
        assert!(w.members[&parent_worker].queue.is_empty());

        assert!(w.stop_task(&owner, &parent, true).unwrap().is_none());
        assert!(w.stop_task(&owner, &parent, true).unwrap().is_none());
        assert_eq!(w.tasks[0].status, "cancelled");
        assert_eq!(w.tasks[1].status, "running");
        assert!(w.members[&child_worker].sending());
        assert_eq!(w.members[&owner].queue.len(), 1);
        assert!(w.members[&owner].queue[0].text.contains("事项已取消"));

        w.finish(&child_worker, &child_input, "完整结果", "review", "");
        assert_eq!(w.tasks[0].status, "cancelled");
        assert_eq!(w.tasks[1].result, "完整结果");
        assert!(w.members[&parent_worker].queue.is_empty());
        let receipt = w.members[&parent_worker].messages.last().unwrap();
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
        let first = begin(&mut w, &dev);
        w.chat(
            &dev,
            "new".into(),
            "加上一项校验".into(),
            String::new(),
            String::new(),
            SendMode::Steer,
        )
        .unwrap();
        w.finish(&dev, &first, "第一版", "review", "");
        assert!(w.members[&main].queue.is_empty());
        let second = begin(&mut w, &dev);
        assert_eq!(second.revision, 2);
        w.finish(&dev, &second, "第二版", "review", "");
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
        let original = begin(&mut w, &parent_agent);
        let child = assign(&mut w, &parent_agent, &child_agent);
        begin(&mut w, &child_agent);
        w.member_mut(&parent_agent).unwrap().enqueue(
            "older-report".into(), "审阅".into(), "子报告".into(), "agent", String::new(), Some(parent.clone()));
        w.member_mut(&parent_agent).unwrap().queue.last_mut().unwrap().revision = original.revision;
        w.recover();
        w.recover();
        for tid in [&parent, &child] {
            assert_eq!(w.tasks.iter().find(|t| &t.id == tid).unwrap().status, "unknown");
        }
        assert!(w.members[&parent_agent].queue.is_empty());
        assert!(w.members[&child_agent].queue.is_empty());
        assert_eq!(w.members[&parent_agent].messages.iter().find(|m| m.id == "older-report").unwrap().status, "interrupted");
    }
    #[test]
    fn crash_reserves_project_until_review_and_does_not_requeue_input() {
        let mut w = configured_workspace();
        let main = w.main.clone();
        let dev = create(&mut w, &main, "开发", "codex");
        for a in w.members.values_mut() {
            a.settings.workspace = "/tmp".into()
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
        assert!(w.writer_blocked(&dev).unwrap().contains("write"));
        assert!(w.writer_blocked(&main).is_none());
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
        let run = begin(&mut w, &dev);
        w.finish(&dev, &run, "已完成", "review", "");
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
}
