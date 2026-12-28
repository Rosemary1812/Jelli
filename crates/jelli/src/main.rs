mod platform;
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
mod attachments;
mod awareness;
mod collaboration;
mod channel;
mod events;
mod exchange;
mod cli;
mod debug;
mod desktop;
mod messaging;
mod engine;
mod engine_install;
mod login;
mod openai_key;
mod notifications;
mod operations;
mod connection;
mod catalog;
mod documents;
mod execution_dir;
mod genui;
mod model;
mod local_settings;
mod presentation;
mod roster;
mod routines;
mod runtime;
mod storage;
mod lifecycle;
mod history;
mod search;
mod guidance;
use fs2::FileExt;
use model::{Input, Member, Workspace};
use jelli::*;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tiny_http::{Header, Response, Server};
use uuid::Uuid;
fn id() -> String {
    Uuid::new_v4().to_string()
}
fn now() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .to_string()
}
fn text(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_owned()
}
fn required(v: &Value, k: &str) -> Result<String, String> {
    let s = text(v, k);
    if s.trim().is_empty() {
        Err(format!("{k} 不能为空"))
    } else {
        Ok(s.trim().into())
    }
}
struct Database {
    trace: debug::Trace,
    conn: Connection,
    state: Workspace,
}
#[derive(Default)]
struct ConnectionCheck {
    latest_attempt: String,
    verified: Option<(String, Settings)>,
}
#[derive(Clone)]
struct App {
    catalogs: Arc<catalog::Catalogs>,
    installs: Arc<engine_install::Installs>,
    db: Arc<Mutex<Database>>,
    changes: Arc<std::sync::Condvar>,
    root: PathBuf,
    address: String,
    tokens: Arc<Mutex<HashMap<String, String>>>,
    workspace_approvals: Arc<Mutex<HashMap<String, mpsc::Sender<bool>>>>,
    controls: Arc<Mutex<HashMap<String, mpsc::Sender<runtime::Control>>>>,
    connections: Arc<Mutex<HashMap<String, HashMap<String, ConnectionCheck>>>>,
    scheduler: mpsc::SyncSender<()>,
}
impl App {
    fn edit<T>(&self, f: impl FnOnce(&mut Workspace) -> Result<T, String>) -> Result<T, String> {
        self.edit_locked(&mut self.db.lock().unwrap(), f)
    }
    fn edit_locked<T>(
        &self,
        db: &mut Database,
        f: impl FnOnce(&mut Workspace) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut next = db.state.clone();
        let result = f(&mut next)?;
        next.reconcile_consultations();
        next.sequence = next.sequence.wrapping_add(1);
        let mut pending = db.trace.pending();
        let tx=db.conn.unchecked_transaction().map_err(|e|e.to_string())?;
        operations::record(&tx,&db.state,&next,&mut pending).map_err(|e|e.to_string())?;
        storage::save(&tx, Some(&db.state), &mut next).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e|e.to_string())?;
        db.trace.commit(pending);
        // Both sidebar and tool deletions commit here. Never unlink a file before commit.
        self.cleanup_replaced_avatars(&db.state, &next);
        db.state = next;
        self.changes.notify_all();
        Ok(result)
    }
    // Adapter events and tool RPCs arrive on different threads. Wait on the
    // request worker for this turn's permission_mode, never the configured mode.
    fn workspace_permission(&self, aid: &str, token: &str, timeout: Duration) -> Result<model::Permission, String> {
        let (db, _) = self.changes.wait_timeout_while(self.db.lock().unwrap(), timeout, |db| {
            db.state.member(aid).is_ok_and(|a|
                a.status == "running" && a.sending() && a.effective_permission.is_none())
        }).unwrap();
        let member = db.state.member(aid)?;
        if member.status != "running" || !member.sending() {
            return Err("回合已结束".into());
        }
        let mode = member.effective_permission.ok_or("内核尚未确认本回合权限，请稍后重试")?;
        drop(db);
        // The same member may have started a new turn while we were waiting.
        if self.tokens.lock().unwrap().get(token).map(String::as_str) != Some(aid) {
            return Err("回合已结束".into());
        }
        Ok(mode)
    }
    fn approve_workspace(&self, aid: &str, token: &str, method: &str, args: &Value) -> Result<Option<model::Permission>, String> {
        if self.workspace_permission(aid, token, Duration::from_secs(5))? == model::Permission::Full {
            return Ok(None);
        }
        let mut approved_creation_mode = None;
        let live = || {
            self.tokens.lock().unwrap().contains_key(token)
                && self.db.lock().unwrap().state.member(aid).is_ok_and(|a| a.status == "running")
        };
        let key = id();
        let (tx, rx) = mpsc::channel();
        self.workspace_approvals.lock().unwrap().insert(key.clone(), tx);
        let result: Result<&str, String> = (|| {
            self.edit(|w| {
                let source_identity = w.member(aid)?.identity().to_owned();
                let (task_id, turn_depth) = {
                    let a = w.member(aid)?;
                    let turn = a.queue.iter().find(|q| q.status == "sending").ok_or("回合已结束")?;
                    (turn.assignment.clone().unwrap_or_default(), turn.event_chain_depth)
                };
                let task_depth = w
                    .tasks
                    .iter()
                    .find(|t| t.id == task_id)
                    .map(|t| t.event_chain_depth.min(u8::MAX as u32) as u8)
                    .unwrap_or(0);
                let depth = turn_depth.max(task_depth);
                let detail = if aid == channel::COORDINATOR && method == "channel_commit" {
                    w.channel_approval_summary(args)?
                } else if method == "agent_create" {
                    let mode = w.creation_permission(args)?;
                    approved_creation_mode = Some(mode);
                    let label = match mode {
                        model::Permission::Ask => "需要确认",
                        model::Permission::Auto => "自动审批",
                        model::Permission::Full => "完全访问",
                    };
                    format!("agent_create（4 分钟后过期）\n新 Agent 权限：{label}\n{args}")
                } else if method == "agent_delete" {
                    let target = required(args, "agent_id")?;
                    let name = w.deletion_target(aid, &target)?;
                    format!("删除 Agent「{name}」({target}) 及其聊天和关联事项？工作区文件会保留。（4 分钟后过期）")
                } else {
                    format!("{method}（4 分钟后过期）\n{args}")
                };
                w.member_mut(aid)?.approvals.push(Approval {
                    id: key.clone(), task_id: task_id.clone(),
                    method: format!("workspace/{method}"), detail,
                    status: "pending".into(),
                    event_chain_depth: depth as u32,
                    ..Default::default()
                });
                w.dispatch_event_internal(
                    None,
                    "approval_pending",
                    &source_identity,
                    &task_id,
                    json!({"approval_id": key, "method": format!("workspace/{method}")}),
                    &format!("approval_pending:{key}"),
                    depth,
                );
                Ok(())
            })?;
            self.wake_pending();
            let deadline = std::time::Instant::now() + Duration::from_secs(240);
            loop {
                if std::time::Instant::now() >= deadline { break Ok("expired"); }
                if !live() { break Ok("expired"); }
                match rx.recv_timeout(Duration::from_millis(200)) {
                    Ok(true) => break Ok("accept"),
                    Ok(false) => break Ok("decline"),
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(_) => break Ok("expired"),
                }
            }
        })();
        self.workspace_approvals.lock().unwrap().remove(&key);
        let status: &str = result?;
        self.edit(|w| {
            if let Some(p) = w.member_mut(aid)?.approvals.iter_mut().find(|p| p.id == key) {
                p.status = status.into();
            }
            Ok(())
        })?;
        if status != "accept" || !live() {
            return Err("用户未授权此操作或回合已结束".into());
        }
        Ok(approved_creation_mode)
    }
    fn api(&self, method: &str, args: &Value, engine: Option<&str>, approved_creation_mode: Option<model::Permission>) -> Result<Value, String> {
        let aid = engine
            .map(String::from)
            .or_else(|| {
                args["agentId"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(String::from)
            })
            .unwrap_or_else(|| self.db.lock().unwrap().state.main.clone());
        if engine == Some(channel::COORDINATOR) {
            return match method {
                "channel_context" => self.db.lock().unwrap().state.channel_context(&self.root),
                "channel_commit" => {
                    let (result, stops) = self.edit(|w| w.channel_commit(&self.root, args))?;
                    for (target, mid) in stops {
                        let _ = self.control(&target, runtime::Control::Stop(mid));
                    }
                    self.wake_pending();
                    Ok(result)
                }
                _ => Err("频道协调回合无权调用此工具".into()),
            };
        }
        if engine.is_some()
            && !matches!(
                method,
                "context"
                    | "routine_list"
                    | "routine_create"
                    | "routine_set_enabled" | "routine_edit" | "routine_cancel"
                    | "agent_list"
                    | "agent_create"
                    | "agent_delete"
                    | "agent_update_profile"
                    | "message_edit"
                    | "task_ask"
                    | "approval_answer"
                    | "event_rule_create"
                    | "event_rule_list"
                    | "event_rule_update"
                    | "event_emit"
                    | "session_list"
                    | "session_read"
                    | "attachment_list"
                    | "attachment_read"
                    | "message_user"
                    | "agent_message"
                    | "agent_message_status"
                    | "task_start"
                    | "task_read"
                    | "task_checkpoint"
                    | "task_continue"
                    | "task_review"
                    | "task_stop"
                    | "memory_list"
                    | "memory_save"
                    | "memory_delete"
                    | "memory_read"
                    | "memory_update"
                    | "present_files"
                    | "present_pull_request"
                    | "present_ui"
            )
        {
            return Err("此操作只允许用户使用".into());
        }
        let tool = if engine.is_some() && method != "context" {
            let mut db = self.db.lock().unwrap();
            let Database { state, trace, .. } = &mut *db;
            if trace.enabled() && let Ok(member) = state.member(&aid) {
                let task = member.queue.iter().find(|q| q.status == "sending")
                    .and_then(|q| q.assignment.as_deref()).unwrap_or_default();
                trace.push("tool", member.identity(), "", task, "started", method);
                Some((member.identity().to_owned(), task.to_owned()))
            } else {
                None
            }
        } else {
            None
        };
        let result = self.dispatch(method, args, engine, aid, approved_creation_mode);
        if let Some((agent, task)) = tool {
            let status = if result.is_ok() { "completed" } else { "failed" };
            self.db.lock().unwrap().trace.push("tool", &agent, "", &task, status, method);
        }
        result
    }

    fn dispatch(&self, method: &str, args: &Value, engine: Option<&str>, aid: String, approved_creation_mode: Option<model::Permission>) -> Result<Value, String> {
        let snapshot = || self.db.lock().unwrap().state.view(&aid);
        match method {
            "debug_events" => self.db.lock().unwrap().trace.command(&required(args,"action")?),
            "channel_set_enabled" => {
                let enabled = args["enabled"].as_bool().ok_or("enabled 必须为布尔值")?;
                self.edit(|w| w.set_channel_enabled(enabled))?;
                if enabled {
                    self.wake_pending();
                }
                Ok(json!(enabled))
            }
            "channel_read" => self.db.lock().unwrap().state.channel_read(),
            "channel_send" => {
                required(args, "request_id")?;
                let main = self.db.lock().unwrap().state.main.clone();
                self.mutate(method,args,&main,None,|w| w.channel_send(&self.root,args))?;
                self.wake_pending();
                self.db.lock().unwrap().state.channel_read()
            }
            "workspace_search" => {
                let state = self.db.lock().unwrap().state.clone();
                let limit = args["limit"].as_u64().map(|n| n.clamp(1, 500) as usize);
                Ok(json!(state.search_limited(&text(args, "query"), limit.unwrap_or(usize::MAX))))
            },
            "setup_receipt" => {
                let key = format!("false:{aid}:{}", required(args, "request_id")?);
                let db = self.db.lock().unwrap();
                if let Some(receipt) = storage::receipt(&db.conn, &key)?
                    && receipt["method"] == "complete_setup" {
                    if receipt["input"]["initial_args"] != args["initial_args"] {
                        return Err("请求编号已用于其他操作".into());
                    }
                    return Ok(json!(db.state.member(&aid)?.summary()));
                }
                Ok(Value::Null)
            }
            "sessions" => self.sessions(args),
            "events" => self.events(args),
            "status" => Ok(json!({"version":env!("CARGO_PKG_VERSION"),"protocol":DAEMON_PROTOCOL,"workspace":self.root,"notification":self.notification_status()})),
            "set_default_agent_permission" => {
                let mode = model::Permission::parse(&required(args, "mode")?)?;
                self.edit(|w| {
                    w.default_agent_permission = mode;
                    Ok(json!(true))
                })
            }
            "set_permission" => self.mutate(method,args,&aid,engine,|w| {
                let raw = args["mode"].as_str().ok_or("无效权限模式")?;
                let mode = model::Permission::parse(raw)?;
                let member = w.member_mut(&aid)?;
                member.permission = mode;
                if !member.queue.iter().any(|q| q.status == "sending") {
                    member.effective_permission = None;
                    member.permission_detail.clear();
                }
                Ok(json!(true))
            }),
            // Counts alone do not distinguish the older scheduler with fixed caps.
            "snapshot" if args["probe"] == true && args["desktop"] != true => {
                let mut probe = self.read_snapshot(&aid, args)?;
                probe["supports_dynamic_dispatch"] = json!(true);
                Ok(probe)
            }
            "snapshot" => self.read_snapshot(&aid, args),
            "task_detail" => Ok(json!(self.db.lock().unwrap().state.task_detail(&aid, &required(args, "id")?)?)),
            "thread_page" => self.read_thread(&aid, args),
            "present_ui" => self.present_ui(&aid, args),
            "ui_submit" => self.ui_submit(&aid, args),
            "present_pull_request" => self.present_pull_request(&aid, args),
            "present_files" => self.present_files(&aid, args),
            "attachment_preview" => Ok(self.attachment_data(&text(args, "text"))),
            "context" => {
                let mut s = snapshot()?;
                let (identity, documents, suppress_recent) = {
                    let db = self.db.lock().unwrap();
                    let actor = db.state.member(&aid)?;
                    let owner = db.state.identity_member(&aid)?;
                    let suppress = engine.is_some()
                        && (args["include_recent_messages"] == false
                            || actor.queue.iter().any(|q| {
                                q.status == "sending" && (q.handoff.is_some() || q.text.starts_with("内核交接历史（"))
                            }));
                    if engine.is_some() {
                        if actor.queue.iter().any(|q| q.status == "sending" && q.standalone) {
                            s.messages.clear();
                        }
                        let (running, _) = actor.running_engine();
                        s.settings.kernel.clone_from(&running.kernel);
                        s.settings.workspace.clone_from(&running.workspace);
                    }
                    (owner.id.clone(), documents::load(&self.root, owner)?, suppress)
                };
                let recent_messages = if suppress_recent {
                    Vec::new()
                } else {
                    s.messages
                        .iter()
                        .rev()
                        .filter(|m| !m.text.is_empty() && (engine.is_none() || guidance::delivered(m)))
                        .take(24)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .map(|m| ModelMessage {
                            role: m.role.clone(),
                            text: m.text.clone(),
                        })
                        .collect()
                };
                let agents_for_model: Vec<ModelAgent> = {
                    let db = self.db.lock().unwrap();
                    s.agents
                        .iter()
                        .map(|a| {
                            let mut m = ModelAgent::from(a);
                            if m.duty.is_empty()
                                && let Ok(member) = db.state.member(&a.id)
                            {
                                m.duty = documents::profile_summary(&self.root, member).0;
                            }
                            m
                        })
                        .collect()
                };
                let ctx = ModelContext {
                    agent_documents: ModelDocuments {
                        profile: documents.profile,
                        memory: documents.memory,
                        memory_revision: documents.memory_revision,
                    },
                    agent_id: identity,
                    name: s.settings.name,
                    kernel: s.settings.kernel,
                    workspace: s.settings.workspace,
                    recent_messages,
                    agents: agents_for_model,
                };
                let mut context = json!(ctx);
                context["channel_enabled"] = json!(s.channel_enabled);
                context["system_prompt"] = json!(engine::prompt::render(&context));
                Ok(context)
            }
            "routine_list" if engine.is_none() && args["all"]==true => {
                let db=self.db.lock().unwrap();
                Ok(json!(db.state.members.values().flat_map(|a|a.routines.iter().map(|r|r.view(a))).collect::<Vec<_>>()))
            }
            "routine_list" => Ok(json!(snapshot()?.routines)),
            "routine_create" | "routine_set_enabled" | "routine_edit" | "routine_cancel" => self.mutate(method,args,&aid,engine,|w| {
                let caller = w.member(&aid)?;
                if engine.is_some() && !caller.owner_id.is_empty() {
                    return Err("独立后台任务不能修改主身份的定时任务".into());
                }
                let owner = caller.identity().to_owned();
                let source = if engine.is_some() {
                    let active = caller.queue.iter().find(|q| q.status == "sending").ok_or("回合已结束")?;
                    if active.id.starts_with("routine:") {
                        return Err("自动化执行期间不能再安排计划".into());
                    }
                    caller.messages.iter().find(|m| m.id == active.id && m.role == "user").cloned()
                } else {
                    None
                };
                let ceiling = if engine.is_some() {
                    caller.effective_permission.unwrap_or_default().min(caller.permission)
                } else { caller.permission };
                let member = w.member_mut(&owner)?;
                member.require_connection()?;
                let ceiling = ceiling.min(member.permission);
                let now = jiff::Timestamp::now();
                if method == "routine_create" {
                    member.create_from_message(args, ceiling, now, source.as_ref())
                } else if matches!(method,"routine_cancel"|"routine_edit") {
                    member.change_routine(args,ceiling,now,method=="routine_cancel")
                } else {
                    member.set_routine_enabled(args, ceiling, now)
                }
            }).and_then(|row|self.synced(row)),
            "create_assistant" => {
                let original = snapshot()?.settings;
                let mut settings = original.clone();
                let key = text(args, "engine");
                if !key.is_empty() {
                    self.select_local_engine(&mut settings, &key)?;
                }
                if args["kernel"].as_str().is_some_and(|k| k != settings.kernel) {
                    return Err("内核已变化，请重新打开创建窗口".into());
                }
                // A missing model inherits the profile. An explicit empty value requests CLI defaults.
                let selected = args["model"].as_str();
                if let Some(id) = selected {
                    settings.thinking_effort.clear();
                    match settings.kernel.as_str() {
                        "codex" => id.clone_into(&mut settings.codex_model),
                        "pi" => {
                            id.clone_into(&mut settings.model);
                            settings.provider = if id.is_empty() && args["provider"] != "openai" {
                                String::new()
                            } else { text(args, "provider") };
                        }
                        "claude" if !id.is_empty() => return Err("Claude Code 仅支持默认模型".into()),
                        _ => id.clone_into(&mut settings.acp_model),
                    }
                }
                self.require_engine_enabled(&settings)?;
                if !key.is_empty() || selected.is_some() {
                    connection::probe(&settings)?;
                }
                self.mutate(method,args,&aid,engine,|w| {
                    w.require_engine_enabled(&settings)?;
                    if aid != w.main || w.member(&aid)?.settings != original {
                        return Err("主 Agent 配置已变化，请重新打开创建窗口".into());
                    }
                    w.member(&aid)?.require_connection()?;
                    settings.name = required(args, "name")?;
                    settings.duty.clear();
                    let mut member = model::Member::new(settings);
                    member.set_appearance(args)?;
                    self.update_avatar(&mut member, args)?;
                    let id = member.id.clone();
                    w.insert_agent(member)?;
                    Ok(json!(id))
                })
            }
            "agent_list" => {
                if engine.is_some() {
                    let db = self.db.lock().unwrap();
                    Ok(json!(db.state.agent_list_awareness(&self.root)))
                } else {
                    Ok(json!(snapshot()?.agents))
                }
            }
            "session_list" => {
                let db = self.db.lock().unwrap();
                db.state.session_list(args)
            }
            "session_read" => {
                let db = self.db.lock().unwrap();
                db.state.session_read(args)
            }
            "attachment_list" => {
                let db = self.db.lock().unwrap();
                db.state.attachment_list(args)
            }
            "attachment_read" => {
                let db = self.db.lock().unwrap();
                db.state.attachment_read(&self.root, args)
            }
            "message_user" => self.edit(|w| w.member_mut(&aid)?.message_user(args)),
            "agent_message" => {
                let out = self.edit(|w| w.agent_message(&self.root, &aid, args))?;
                self.wake_pending();
                Ok(out)
            }
            "agent_message_status" => {
                let db = self.db.lock().unwrap();
                db.state.agent_message_status(args)
            }
            "message_edit" => self.edit(|w| w.edit_message(&aid, args)),
            "agent_update_profile" => {
                let root = self.root.clone();
                let is_user = engine.is_none();
                self.edit(|w| w.update_agent_profile(&root, &aid, args, is_user))
            }
            "task_ask" => self.edit(|w| w.task_ask(&aid, args)),
            "approval_answer" => {
                let is_user = engine.is_none();
                let (ctrl, out) = self.edit(|w| w.answer_approval(&aid, args, is_user))?;
                if let Some((target, approval_id, accept)) = ctrl {
                    let decision = if accept { "accept" } else { "decline" }.to_owned();
                    let _ = self.control(&target, runtime::Control::Approval(approval_id, decision));
                }
                self.wake_pending();
                Ok(out)
            }
            "agent_delete" => {
                let caller = engine.ok_or("该工具仅供主 Agent 使用")?;
                let target = required(args, "agent_id")?;
                self.edit(|w| {
                    // The main Agent may have changed while approval was pending.
                    let name = w.deletion_target(caller, &target)?.to_owned();
                    w.delete_agent(&target)?;
                    Ok(json!({"id": target, "name": name}))
                })
            }
            "agent_create" => {
                let created = self.mutate(method, args, &aid, engine, |w| {
                    if let Some(approved) = approved_creation_mode {
                        if approved != w.creation_permission(args)? {
                            return Err("新 Agent 的默认权限已更改，请重新请求创建".into());
                        }
                    } else if engine.is_some() && w.member(&aid)?.effective_permission != Some(model::Permission::Full) {
                        return Err("当前回合权限已变化，请重新请求创建".into());
                    }
                    w.create(&aid, args)
                })?;
                if engine.is_some() {
                    let agent: Agent = serde_json::from_value(created).map_err(|e| e.to_string())?;
                    Ok(json!(ModelAgent::from(&agent)))
                } else {
                    Ok(created)
                }
            }
            "chat" => {
                let message = required(args, "text")?;
                let mid = required(args, "id")?;
                if mid.starts_with("routine:") || mid.starts_with("reply:") || mid.starts_with("ui-event-"){return Err("保留的消息编号".into());}
                let mode = match args.get("sendMode").map(Value::as_str) {
                    None | Some(Some("steer")) => model::SendMode::Steer,
                    Some(Some("queue")) => model::SendMode::Queue,
                    _ => return Err("未知的发送模式".into()),
                };
                let (message, attachments) = presentation::chat_attachments(&self.root, &message);
                self.mutate(method,args,&aid,engine,|w| {
                    w.chat(
                        &aid,
                        mid.clone(),
                        message,
                        text(args, "replyTo"),
                        text(args, "taskId"),
                        mode,
                    )?;
                    let member = w.member_mut(&aid)?;
                    if attachments["files"]
                        .as_array()
                        .is_some_and(|f| !f.is_empty())
                    {
                        let session = member.session.clone();
                        if let Some(message) = member.messages.by_id_mut(&mid) {
                            if message.content.is_empty() {
                                message.content.push(Presentation {
                                    id: id(),
                                    kind: "files".into(),
                                    version: 1,
                                    agent_id: aid.clone(),
                                    session,
                                    data: attachments.to_string(),
                                });
                            }
                        }
                    }
                    Ok(())
                })?;
                self.wake_pending();
                Ok(json!(true))
            }
            "set_engine_enabled" => self.set_engine_enabled(args),
            "has_open_ai_key" => Ok(json!(openai_key::configured(&self.root)?)),
            "save_open_ai_key" => {
                openai_key::save(&self.root, args["key"].as_str().unwrap_or_default())?;
                self.edit(|w| {
                    for member in w.members.values_mut() {
                        if member.settings.kernel == "pi" && member.settings.provider == "openai" {
                            member.clear_key_error();
                        }
                    }
                    Ok(())
                })?;
                Ok(json!(true))
            }
            "remove_open_ai_key" => {
                openai_key::remove(&self.root)?;
                Ok(json!(true))
            }
            "local_engines" => self.local_engines(),
            "engine_install_commands" => Ok(engine_install::commands()),
            "engine_install_status" => Ok(self.installs.status()),
            "install_engine" => self.installs.start(required(args, "id")?, self.machine_settings()),
            "cancel_engine_install" => self.installs.cancel(&required(args, "id")?),
            "save_local_engine" => self.save_local_engine(args),
            "engine_metadata" => {
                let mut settings = self.machine_settings();
                settings.kernel = required(args, "id")?;
                self.require_engine_enabled(&settings)?;
                connection::metadata(&settings)
            }
            "diagnose_local_engine" => self.diagnose_local_engine(&required(args, "id")?),
            "local_usage" => Ok(json!(self.db.lock().unwrap().state.local_usage())),
            "agent_skills" => {
                let settings = {
                    let db = self.db.lock().unwrap();
                    let member = db.state.member(&aid)?;
                    if member.setup() != "ready" { return Ok(json!([])); }
                    db.state.require_engine_enabled(&member.settings)?;
                    member.settings.clone()
                };
                engine::probe::agent_skills(&settings).map_err(|e| e.to_string())
            }
            "discover_agents" => {
                let settings = snapshot()?.settings;
                let mut engines = connection::discover(&settings)?;
                let db = self.db.lock().unwrap();
                engines.retain(|k| !db.state.disabled_engines.contains(k));
                Ok(json!(engines))
            }
            "set_main_agent" | "delete_agent" => {
                let target = required(args, "agent_id")?;
                required(args, "request_id")?;
                self.mutate(method, args, &target, engine, |w| {
                    if method == "set_main_agent" {
                        w.set_main_agent(&target)?;
                    } else {
                        w.delete_agent(&target)?;
                    }
                    Ok(json!(true))
                })
            }
            "rename_agent" => {
                let name = required(args, "name")?;
                self.mutate(method,args,&aid,engine,|w| {
                    if w.members.values().any(|m| m.owner_id.is_empty() && m.id != aid && m.settings.name == name) {
                        return Err("已有同名 Agent".into());
                    }
                    let member = w.member_mut(&aid)?;
                    if member.setup() != "ready" {
                        return Err("请先完成本地 Agent 的连接".into());
                    }
                    if args.get("mascot").is_some() || args.get("tint").is_some() {
                        member.set_appearance(args)?;
                    }
                    self.update_avatar(member, args)?;
                    member.settings.name = name;
                    Ok(json!(true))
                })
            }
            "engine_models" | "switch_engine" => {
                let mut candidate: Settings = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
                let current = snapshot()?;
                let selected = current.settings;
                if selected.kernel.is_empty() {
                    return Err("请先完成本地 Agent 的连接".into());
                }
                candidate.name.clone_from(&selected.name);
                candidate.workspace.clone_from(&selected.workspace);
                candidate.duty.clone_from(&selected.duty);
                model::kernel(&candidate.kernel)?;
                candidate.validate_acp()?;
                self.require_engine_enabled(&candidate)?;
                if method == "engine_models" {
                    return self.catalogs.read(candidate);
                }
                // An ACP probe opens a throwaway session. Validate a model change
                // on the loaded session instead, before sending the next prompt.
                let reuse_acp = !matches!(candidate.kernel.as_str(), "pi" | "codex" | "claude")
                    && model::same_engine(&selected, &candidate)
                    && self.root.join("agents").join(&aid)
                        .join(format!("{}-{}.json", candidate.kernel, current.pi_session)).is_file();
                if !reuse_acp {
                    self.catalogs.verify_switch(&candidate)?;
                }
                self.mutate(method,args,&aid,engine,|w| {
                    w.require_engine_enabled(&candidate)?;
                    connection::validate_change(&self.root, w.member(&aid)?, &candidate)?;
                    w.switch_engine(&aid, &selected, candidate)
                })?;
                self.wake_pending();
                Ok(json!(true))
            }
            "connect_agent" => {
                let mut settings: Settings =
                    serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
                model::kernel(&settings.kernel)?;
                settings.validate_acp()?;
                if !PathBuf::from(&settings.workspace).is_dir() {
                    return Err("工作目录无效".into());
                }
                self.require_engine_enabled(&settings)?;
                // Naming follows the connection check and does not affect the engine configuration.
                settings.name.clear();
                let proof = id();
                {
                    let mut connections = self.connections.lock().unwrap();
                    if self.db.lock().unwrap().state.member(&aid)?.setup() == "ready" {
                        return Err("这个助手已经完成连接".into());
                    }
                    connections.entry(aid.clone()).or_default()
                        .entry(settings.kernel.clone()).or_default().latest_attempt = proof.clone();
                }
                connection::probe(&settings)?;
                let mut connections = self.connections.lock().unwrap();
                let check = connections
                    .get_mut(&aid)
                    .and_then(|checks| checks.get_mut(&settings.kernel))
                    .filter(|check| check.latest_attempt == proof)
                    .ok_or("已选择其他连接")?;
                check.verified = Some((proof.clone(), settings));
                Ok(json!(proof))
            }
            "settings" | "complete_setup" => {
                let settings: Settings =
                    serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
                model::kernel(&settings.kernel)?;
                settings.validate_acp()?;
                if settings.name.trim().is_empty() || !PathBuf::from(&settings.workspace).is_dir() {
                    return Err("名字或工作目录无效".into());
                }
                let completing = method == "complete_setup";
                if completing {
                    let connections = self.connections.lock().unwrap();
                    let (proof, probed) = connections
                        .get(&aid)
                        .and_then(|checks| checks.get(&settings.kernel))
                        .and_then(|check| check.verified.as_ref())
                        .ok_or("请重新连接本地 Agent")?;
                    let mut proposed = settings.clone();
                    proposed.name.clear();
                    if Some(proof.as_str()) != args["connection"].as_str() || &proposed != probed {
                        return Err("连接配置已更改，请重新连接".into());
                    }
                }
                self.mutate(method,args,&aid,engine,|w| {
                    w.require_engine_enabled(&settings)?;
                    let member = w.member(&aid)?;
                    if completing {
                        if member.setup() == "ready" {
                            return Err("这个助手已经完成连接".into());
                        }
                        if member.setup() == "migration" && settings.name != member.settings.name {
                            return Err("迁移时请保留助手的原名".into());
                        }
                    } else if member.setup() != "ready" {
                        return Err("请先完成本地 Agent 的连接".into());
                    }
                    if w.members
                        .values()
                        .any(|m| m.owner_id.is_empty() && m.id != aid && m.settings.name == settings.name)
                    {
                        return Err("已有同名 Agent".into());
                    }
                    let previous = member.settings.clone();
                    let sending = member.sending();
                    if sending && (!model::same_engine(&previous, &settings)
                        || settings.name != previous.name || settings.duty != previous.duty)
                    {
                        return Err("请等待当前回合结束后切换设置".into());
                    }
                    if completing {
                        // Migrated queued work has no usable engine to freeze.
                        let outstanding = w.outstanding(&aid);
                        let a = w.member_mut(&aid)?;
                        a.start_session(outstanding);
                        a.settings = settings;
                        a.effective_permission = None;
                        a.permission_detail.clear();
                    } else {
                        connection::validate_change(&self.root, member, &settings)?;
                        w.switch_engine(&aid, &previous, settings)?;
                    }
                    if !sending {
                        let a = w.member_mut(&aid)?;
                        a.status = "idle".into();
                        a.error.clear();
                    }
                    Ok(())
                })?;
                if completing {
                    self.connections.lock().unwrap().remove(&aid);
                    self.wake_pending();
                }
                Ok(json!(true))
            }
            "task_start" | "task_continue" => {
                let out = self
                    .mutate(method,args,&aid,engine,|w| w.assign(&aid, args, method == "task_continue", engine.is_none(), &self.root))?;
                self.wake_pending();
                Ok(out)
            }
            "task_checkpoint" => self.mutate(method, args, &aid, engine, |w| w.checkpoint(&aid, args)),
            "task_read" => {
                let db = self.db.lock().unwrap();
                let s = db.state.view(&aid)?;
                let tid = text(args, "id");
                let record = |t: &Task| db.state.task_record(&aid, t, engine.is_some());
                if tid.is_empty() {
                    Ok(Value::Array(s.tasks.iter().map(record).collect()))
                } else {
                    Ok(record(s.tasks.iter().find(|t| t.id == tid).ok_or("事项不存在")?))
                }
            }
            "event_rule_create" => {
                let is_user = engine.is_none();
                self.edit(|w| w.create_event_rule(&aid, args, is_user))
            }
            "event_rule_list" => {
                let db = self.db.lock().unwrap();
                db.state.list_event_rules(args)
            }
            "event_rule_update" => {
                let is_user = engine.is_none();
                self.edit(|w| w.update_event_rule(&aid, args, is_user))
            }
            "event_emit" => {
                let root = self.root.clone();
                let is_user = engine.is_none();
                let out = self.edit(|w| w.emit_event(&root, &aid, args, is_user))?;
                self.wake_pending();
                Ok(out)
            }
            "task_review" => {
                let out = self.mutate(method,args,&aid,engine,|w| {
                    let tid = required(args, "id")?;

                    let idx = w.tasks.iter()
                        .position(|t| t.id == tid && w.can_direct(t, &aid, false))
                        .ok_or("找不到自己派发的事项")?;
                    let t = &mut w.tasks[idx];
                    if t.status != "review" {
                        return Err("事项尚不可审阅".into());
                    }
                    let decision = review(args, t)?;
                    t.review = format!(
                        "{}\n{}",
                        text(&decision, "summary"),
                        decision["evidence"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("\n")
                    );
                    if args["accept"] == true {
                        t.status = "completed".into();
                        let ev_assignee = t.assignee_id.clone();
                        let ev_tid = t.id.clone();
                        let ev_title = t.title.clone();
                        let ev_rev = t.revision;
                        let ev_res = t.result.clone();
                        let ev_depth = t.event_chain_depth.min(u8::MAX as u32) as u8;
                        w.dispatch_event_internal(
                            None,
                            "task_completed",
                            &ev_assignee,
                            &ev_tid,
                            json!({"title": ev_title, "status": "completed", "result": ev_res}),
                            &format!("task:{ev_tid}:{ev_rev}:completed"),
                            ev_depth,
                        );
                    }
                    Ok(json!(true))
                })?;
                self.wake_pending();
                Ok(out)
            }
            "task_stop" => {
                let tid = required(args, "id")?;
                let cascade = args.get("cascade").and_then(Value::as_bool).unwrap_or(false);
                let (targets, report) = self.mutate(method, args, &aid, engine, |w| {
                    w.stop_task_tree(&aid, &tid, engine.is_none(), cascade)
                })?;
                for (target, mid) in targets {
                    let _ = self.control(&target, runtime::Control::Stop(mid));
                }
                self.wake_pending();
                if cascade {
                    Ok(report)
                } else {
                    Ok(json!(true))
                }
            }
            "resume_guidance" => {
                let mid = required(args, "id")?;
                self.mutate(method,args,&aid,engine,|w| {
                    w.resume_message(&aid, &mid)
                })?;
                self.wake_pending();
                Ok(json!(true))
            }
            "main_stop" => {
                let mid = self.mutate(method,args,&aid,engine,|w| {
                    let a = w.member_mut(&aid)?;
                    if a.sending() {
                        a.status = "stopping".into();
                    }
                    let saved: Vec<_> = a.queue.iter().filter(|q| q.status == "queued" && !q.parent.is_empty())
                        .map(|q| q.id.clone()).collect();
                    for mid in saved { a.delivery(&mid, "paused"); }
                    let pending: Vec<_> = w
                        .member(&aid)?
                        .queue
                        .iter()
                        .filter(|q| q.status == "queued" && (args.get("session_id").is_none() || q.assignment.is_none()))
                        .cloned()
                        .collect();
                    for q in pending {
                        w.finish(&aid, &q, "", "cancelled", "用户取消排队输入")
                    }
                    Ok(w.member(&aid)?
                        .queue
                        .iter()
                        .find(|q| q.status == "sending" && (args.get("session_id").is_none() || q.assignment.is_none()))
                        .map(|q| q.id.clone()))
                })?;
                self.wake_pending();
                if let Some(mid) = mid {
                    self.control(&aid, runtime::Control::Stop(mid))?
                }
                Ok(json!(true))
            }
            "resolve_directory" => {
                let input = required(args, "input_id")?;
                self.edit(|w| {
                    let directory = w.uncertain_dirs.iter().find(|(dir, held)| {
                        held.contains(&input) && w.members.values().any(|m| (m.id == aid || m.owner_id == aid)
                            && fs::canonicalize(&m.settings.workspace).ok().as_ref() == Some(*dir))
                    }).map(|(dir, _)| dir.clone()).ok_or("核查记录与当前目录不匹配")?;
                    let ids = w.uncertain_dirs.get_mut(&directory).unwrap();
                    ids.retain(|id| id != &input);
                    if ids.is_empty() {
                        w.uncertain_dirs.remove(&directory);
                    }
                    Ok(())
                })?;
                self.wake_pending();
                Ok(json!(true))
            }
            "recover_session" => {
                let session = required(args, "session")?;
                let fresh = args["fresh"].as_bool().ok_or("缺少恢复方式")?;
                let fork = match args.get("fork") {
                    None => false,
                    Some(v) => v.as_bool().ok_or("无效的恢复方式")?,
                };
                // A delayed poll must never recover a different failure or start a new session.
                let expected = args["expected_writer"].as_str().unwrap_or_default();
                let automatic = !expected.is_empty();
                if fork && fresh { return Err("不能同时创建分支和新会话".into()); }
                let check = |a: &model::Member| {
                    if automatic && (fresh || fork || a.settings.kernel != "codex"
                        || a.error != expected || !expected.ends_with(" already has an active writer"))
                    {
                        return Err("会话占用状态已变化，请刷新后重试".into());
                    }
                    if a.session != session || a.status != "error" || a.sending() || !a.owner_id.is_empty() {
                        return Err("会话状态已变化，请刷新后重试".to_string());
                    }
                    Ok(())
                };
                let dir = self.root.join("agents").join(&aid);
                let (settings, error, permission, _guard) = {
                    let db = self.db.lock().unwrap();
                    let a = db.state.member(&aid)?;
                    check(a)?;
                    // A second click while the RPC is in flight must not mint
                    // another native fork before the first one is committed.
                    let guard = if dir.is_dir() {
                        let file = OpenOptions::new().create(true).append(true)
                            .open(dir.join("recovery.lock")).map_err(|e| e.to_string())?;
                        file.try_lock_exclusive().map_err(|_| "会话正在恢复，请稍后重试")?;
                        Some(file)
                    } else { None };
                    (a.settings.clone(), a.error.clone(), a.permission, guard)
                };
                // Never hold the workspace lock during a provider handshake.
                let forked = if fresh { None } else {
                    self.require_engine_enabled(&settings)?;
                    connection::reconnect(&settings, &dir, &session, permission, &error, fork, automatic)
                        .inspect_err(|reason| {
                            if automatic { return; }
                            let db = self.db.lock().unwrap();
                            if let Ok(a) = db.state.member(&aid) && a.session == session {
                                let _ = lifecycle::failed_recovery(&db.conn, a, fork, reason);
                            }
                        })?
                };
                self.edit(|w| {
                    if !fresh { w.require_engine_enabled(&settings)?; }
                    let outstanding = if fresh { w.outstanding(&aid) } else { String::new() };
                    let a = w.member_mut(&aid)?;
                    check(a)?;
                    if a.settings != settings || a.error != error || a.permission != permission {
                        return Err("会话状态已变化，请刷新后重试".into());
                    }
                    if let Some(branch) = &forked {
                        branch.save(&dir)?;
                        a.session.clone_from(&branch.session);
                        for routine in &mut a.routines {
                            if routine.plan.target_id == session {
                                routine.plan.target_id.clone_from(&a.session);
                            }
                        }
                        a.queue.retain(|q| q.status != "handoff");
                    } else if fresh {
                        a.start_session(outstanding);
                    }
                    if fresh || fork {
                        a.effective_permission = None;
                        a.permission_detail.clear();
                    }
                    for q in &mut a.queue {
                        if q.assignment.is_none() && matches!(q.status.as_str(), "paused" | "not_sent")
                            && a.messages.iter().any(|m| m.id == q.id && m.role == "user")
                            && q.engine.as_ref().is_none_or(|e| e.session == session)
                        {
                            if fresh || fork {
                                q.engine = None;
                                q.handoff = None;
                            }
                            if fresh { q.require_resume = false; }
                            if fork || (!fresh && error.ends_with(" already has an active writer")) {
                                q.require_resume = true;
                            }
                        }
                    }
                    a.recovery = Some(crate::lifecycle::Recovery {
                        automatic,
                        fork: forked.as_ref().map(|f| (f.source_thread.clone(), f.thread.clone())), fresh,
                    });
                    a.status = "idle".into();
                    a.activity.clear();
                    a.error.clear();
                    Ok(())
                })?;
                Ok(json!(true))
            }
            "main_restart" => {
                self.edit(|w| {
                    let a = w.member_mut(&aid)?;
                    if a.queue.iter().any(|q| q.status == "sending") {
                        return Err("当前回合尚未结束".into());
                    }
                    a.status = "idle".into();
                    a.error.clear();
                    Ok(())
                })?;
                self.wake_pending();
                Ok(json!(true))
            }
            "memory_read" => {
                let db = self.db.lock().unwrap();
                let docs = documents::load(&self.root, db.state.identity_member(&aid)?)?;
                Ok(json!({"content":docs.memory,"revision":docs.memory_revision}))
            }
            "memory_update" => {
                let revision = args["revision"].as_str().ok_or("请先调用 memory_read 获取当前 revision")?;
                let content = args["content"].as_str().ok_or("缺少新的记忆文档")?;
                let mut db = self.db.lock().unwrap();
                if engine.is_some() && !db.state.member(&aid)?.owner_id.is_empty() {
                    return Err("独立后台任务不能修改主身份的长期记忆".into());
                }
                let member = db.state.identity_member(&aid)?;
                let sequence = db.state.sequence.wrapping_add(1);
                // Reserve the version first so a rejected DB write cannot leave
                // a changed document hidden behind an unchanged desktop cursor.
                let tx = db.conn.unchecked_transaction().map_err(|e| e.to_string())?;
                storage::write_sequence(&tx, sequence)?;
                documents::update_memory(&self.root, member, revision, content)?;
                // The file is authoritative once replaced. Even a failed SQLite
                // commit must invalidate the live cursor and tell waiters to read.
                let result = tx.commit();
                db.state.sequence = sequence;
                self.changes.notify_all();
                result.map_err(|e| format!("记忆已保存，工作区版本提交失败：{e}"))?;
                Ok(json!(true))
            }
            "memory_list" => {
                let db = self.db.lock().unwrap();
                let member = db.state.identity_member(&aid)?;
                let (id, memories) = (member.id.clone(), member.memories.clone());
                drop(db);
                Ok(json!(documents::legacy_view(&self.root, &id, memories)?))
            }
            "memory_save" | "memory_delete" => Err(
                "旧版记忆写入接口已停用。请用 memory_read 获取当前文档和 revision，再用 memory_update 保存修改。".into(),
            ),
            "approval" => {
                let mid = required(args, "id")?;
                let decision = required(args, "decision")?;
                if !matches!(decision.as_str(), "accept" | "decline" | "acceptForSession") {
                    return Err("无效选择".into());
                }
                let (target, approval) = {
                    let db = self.db.lock().unwrap();
                    db.state.members.values().filter(|m| m.id == aid || m.owner_id == aid)
                        .find_map(|m| m.approvals.iter().find(|p| p.id == mid && p.status == "pending")
                            .map(|p| (m.id.clone(), p.clone())))
                        .ok_or("请求已过期")?
                };
                if decision == "accept" && !approval.allows_once() {
                    return Err("该请求不支持单次授权".into());
                }
                if decision == "acceptForSession"
                    && (approval.method != "confirm" || !approval.options.contains(&decision))
                {
                    return Err("该请求不支持会话授权".into());
                }
                if approval.method == "task_question" {
                    let answer_text = args
                        .get("answer")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(decision.as_str());
                    self.edit(|w| {
                        w.answer_approval(
                            &aid,
                            &json!({"id": mid, "decision": decision, "answer": answer_text}),
                            true,
                        )
                    })?;
                    self.wake_pending();
                } else if approval.method.starts_with("workspace/") {
                    let sender = self.workspace_approvals.lock().unwrap().remove(&mid).ok_or("请求已过期")?;
                    sender.send(decision == "accept").map_err(|_| "请求已过期")?;
                    let _ = self.edit(|w| {
                        w.dispatch_event_internal(
                            None,
                            "approval_answered",
                            "user",
                            &approval.task_id,
                            json!({"approval_id": mid, "method": approval.method, "decision": decision, "answered_by": "user"}),
                            &format!("approval_answered:{mid}"),
                            approval.event_chain_depth.min(u8::MAX as u32) as u8,
                        );
                        Ok(())
                    });
                    self.wake_pending();
                } else {
                    self.control(&target, runtime::Control::Approval(mid.clone(), decision.clone()))?;
                    let _ = self.edit(|w| {
                        w.dispatch_event_internal(
                            None,
                            "approval_answered",
                            "user",
                            &approval.task_id,
                            json!({"approval_id": mid, "method": approval.method, "decision": decision, "answered_by": "user"}),
                            &format!("approval_answered:{mid}"),
                            approval.event_chain_depth.min(u8::MAX as u32) as u8,
                        );
                        Ok(())
                    });
                    self.wake_pending();
                }
                Ok(json!(true))
            }
            "shutdown" => {
                let ids = self
                    .db
                    .lock()
                    .unwrap()
                    .state
                    .members
                    .keys()
                    .cloned()
                    .collect::<Vec<_>>();
                for id in ids {
                    self.api("main_stop", &json!({"agentId":id}), None, None)?;
                }
                Ok(json!(true))
            }
            _ => Err("未知操作".into()),
        }
    }
    fn control(&self, aid: &str, c: runtime::Control) -> Result<(), String> {
        self.controls
            .lock()
            .unwrap()
            .get(aid)
            .ok_or("Agent 未连接")?
            .send(c)
            .map_err(|_| "Agent 已断开".into())
    }
    fn wake_pending(&self) {
        // Coalesce notifications. The scheduler scans all eligible queues at each wake.
        let _ = self.scheduler.try_send(());
    }
}
fn review(args: &Value, t: &Task) -> Result<Value, String> {
    if t.id.is_empty() || t.turn.is_empty() || args["requirements_revision"] != t.revision
        || args["worker_request_id"] != t.turn {
        return Err("Controller review target or revision is no longer current".into());
    }
    let bounded = |v: &Value, limit| v.as_str().is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= limit);
    if !bounded(&args["summary"], 8000)
        || !args["evidence"].as_array().is_some_and(|rows|
            (1..=20).contains(&rows.len()) && rows.iter().all(|v| bounded(v, 4000))) {
        return Err("Controller review requires a bounded decision, summary and evidence".into());
    }
    if args["accept"] != true && !bounded(&args["question"], 4000) {
        return Err("Controller question requires bounded text".into());
    }
    let mut result = json!({"decision":"accept","summary":args["summary"],"evidence":args["evidence"]});
    if args["accept"] != true {
        result["decision"] = json!("ask_user");
        result["question"] = args["question"].clone();
    }
    Ok(result)
}
#[test]
fn review_checks_the_turn_question_and_evidence() {
    let task = Task { id:"task".into(), turn:"turn".into(), revision:1, ..Default::default() };
    let mut args = json!({"requirements_revision":1,"worker_request_id":"turn","summary":"checked","evidence":["log"],"question":"Continue?"});
    assert_eq!(review(&args,&task).unwrap()["question"], "Continue?");
    args["question"] = json!(" ");
    assert!(review(&args,&task).is_err());
    args["accept"] = json!(true);
    args["evidence"] = json!(["🪸".repeat(2001)]);
    assert!(review(&args,&task).is_err());
    args["evidence"] = json!([]);
    assert!(review(&args,&task).is_err());
}

// Older daemons keep accepting work for 250 ms after acknowledging exit.
// Even clients that cached the address must commit their turn before replying.
// Reserve the SQLite writer until we own the daemon lock. Never change the route.
fn retire_daemon(
    root: &std::path::Path,
    daemon_lock: &File,
    exit: impl FnOnce() -> Result<Value, String>,
) -> Result<(), String> {
    let db = Connection::open_with_flags(database_path(root), rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|e| e.to_string())?;
    db.busy_timeout(Duration::ZERO).map_err(|e| e.to_string())?;
    db.execute_batch("BEGIN IMMEDIATE").map_err(|e| e.to_string())?;
    // If the response was lost, the old process may still be about to exit.
    let error = exit().err();
    let timeout = if error.is_some() { Duration::from_millis(600) } else { Duration::from_secs(8) };
    let start = std::time::Instant::now();
    while daemon_lock.try_lock_exclusive().is_err() {
        if start.elapsed() >= timeout {
            return Err(error.unwrap_or_else(|| "等待旧版后台退出超时".into()));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

#[test]
fn legacy_exit_blocks_late_writes_even_if_the_reply_is_lost() {
    let root = tempfile::tempdir().unwrap();
    let lock = root.path().join("daemon.lock");
    let old = File::create(&lock).unwrap();
    old.lock_exclusive().unwrap();
    let next = OpenOptions::new().write(true).open(lock).unwrap();
    let db = Connection::open(database_path(root.path())).unwrap();
    db.busy_timeout(Duration::ZERO).unwrap();
    db.execute_batch("CREATE TABLE turns(id INTEGER)").unwrap();
    let mut peer = None;
    retire_daemon(root.path(), &next, || {
        peer = Some(std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(25));
            let result = db.execute("INSERT INTO turns VALUES (1)", []);
            drop(old);
            result
        }));
        Err("lost reply".into())
    }).unwrap();
    let late_write = peer.unwrap().join().unwrap().unwrap_err();
    assert_eq!(late_write.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseBusy));
    let db = Connection::open(database_path(root.path())).unwrap();
    assert_eq!(db.execute("INSERT INTO turns VALUES (2)", []).unwrap(), 1);
}

fn ensure_daemon() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(unix)]
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::Instant;

    let root = data_dir();
    platform::workspace_dir(&root)?;
    // Multiple windows can launch together. Only this check and replacement are serialized.
    let startup = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join("startup.lock"))?;
    startup.lock_exclusive()?;
    let daemon_lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join("daemon.lock"))?;
    let deadline = Instant::now() + Duration::from_secs(8);
    while daemon_lock.try_lock_exclusive().is_err() {
        if let Ok(raw) = fs::read(root.join("endpoint.json"))
            && let Ok(endpoint) = serde_json::from_slice::<Endpoint>(&raw)
            && let Ok(snapshot) = call(&endpoint, "snapshot", json!({"probe":true}))
        {
            if jelli::compatible_daemon(&snapshot) {
                return Ok(());
            }
            if snapshot["daemon_protocol"].as_u64().is_some_and(|version| version > DAEMON_PROTOCOL) {
                return Err("当前后台版本较新且缺少所需功能，请使用匹配的新版客户端。".into());
            }
            let busy = |detail: &str| format!(
                "旧版后台暂时无法退出（{detail}）。请在旧版 Jelli 中处理待确认的请求，等待当前任务结束后重试启动。"
            );
            // Give submissions already in flight priority over an upgrade.
            // Otherwise their commits can stall behind the reservation below.
            std::thread::sleep(Duration::from_millis(25));
            let current = call(&endpoint, "snapshot", json!({"probe":true}))?;
            if current["sequence"] != snapshot["sequence"]
                || ["running_session_count", "queued_session_count", "approval_session_count"]
                    .iter().any(|key| current[*key].as_u64().is_some_and(|n| n > 0))
                || current["attention"].as_array().is_some_and(|items| items.iter().any(|a| a["kind"] == "approval"))
            {
                return Err(busy("还有待处理回合").into());
            }
            // Address the instance we probed, even if another launcher changes the route.
            retire_daemon(&root, &daemon_lock, || call(&endpoint, "daemon_exit", json!({})))
                .map_err(|detail| busy(&detail))?;
            break;
        }
        if Instant::now() >= deadline {
            return Err("后台尚未就绪，请稍后重试启动。".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    FileExt::unlock(&daemon_lock)?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join("daemon.log"))?;
    let mut command = Command::new(std::env::current_exe()?);
    command
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    platform::windows::background(&mut command);
    let mut child = command.spawn()?;
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if request("snapshot", json!({"probe":true})).is_ok_and(|state| jelli::compatible_daemon(&state)) {
            return Ok(());
        }
        if child.try_wait()?.is_some() || Instant::now() >= deadline {
            return Err(format!(
                "后台启动失败，请查看 {} 后重试。",
                root.join("daemon.log").display()
            )
            .into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(windows)]
    platform::windows::isolate_stdio()?;
    match std::env::args().nth(1).as_deref() {
        Some("codex-access") if env_var("JELLI_KERNEL").as_deref() == Ok("pi") => return login::access(),
        Some("cli") => return cli::main(),
        Some("bridge") => return engine::tools::mcp(Some(&PathBuf::from(std::env::args_os().nth(2).ok_or("Missing bridge socket")?))),
        Some("adapter") => return engine::run(),
        Some("connection") => {
            if let Err(error) = engine::check(&std::env::args().nth(2).ok_or("Missing action")?) {
                eprintln!("{error}");
                std::process::exit(1);
            }
            return Ok(());
        }
        _ => {}
    }
    if ["JELLI_ENGINE","JELLI_ENGINE_TOKEN","JELLI_ENDPOINT"].iter().any(|key|env_os(key).is_some()) {
        return Err("请使用活动回合的受限工具".into());
    }
    match std::env::args().nth(1).as_deref() {
        Some("codex-access") => return login::access(),
        Some("use-codex-login") => {
            #[cfg(windows)]
            platform::workspace_dir(&data_dir())?;
            return login::configure(&data_dir(), true);
        }
        _ => {}
    }
    if std::env::args().nth(1).as_deref() == Some("ensure") {
        if let Err(error) = ensure_daemon() {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("rpc") {
        let method = std::env::args().nth(2).unwrap_or("snapshot".into());
        let args: Value = serde_json::from_str(&std::env::args().nth(3).unwrap_or("{}".into()))?;
        println!(
            "{}",
            serde_json::to_string_pretty(&request(&method, args)?)?
        );
        return Ok(());
    }
    let root = data_dir();
    platform::workspace_dir(&root)?;
    fs::create_dir_all(root.join("workspace"))?;
    let lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join("daemon.lock"))?;
    if lock.try_lock_exclusive().is_err() {
        return Ok(());
    }
    if let Err(error) = login::configure(&root, false) {
        eprintln!("Pi 登录配置升级失败：{error}");
    }
    let conn = Connection::open(database_path(&root))?;
    let state = storage::open(&conn, &root)?;
    let server = Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
    let endpoint = Endpoint {
        address: server.server_addr().to_string(),
        token: id(),
    };
    let (scheduler, jobs) = mpsc::sync_channel(1);
    let app = App {
        changes: Default::default(),
        catalogs: Default::default(),
        installs: Default::default(),
        scheduler,
        db: Arc::new(Mutex::new(Database { conn, state, trace: debug::Trace::default() })),
        root: root.clone(),
        address: endpoint.address.clone(),
        tokens: Default::default(),
        workspace_approvals: Default::default(),
        controls: Default::default(),
        connections: Default::default(),
    };
    let mut ep = tempfile::NamedTempFile::new_in(&root)?;
    ep.write_all(&serde_json::to_vec(&endpoint)?)?;
    ep.persist(root.join("endpoint.json"))?;
    let runner = app.clone();
    std::thread::Builder::new().spawn(move || runtime::schedule(runner, jobs))?;
    routines::start(app.clone())?;
    app.wake_pending();

    serve_rpc(server, app, endpoint);
    Ok(())
}

// Desktop operations that wait on an external process must not block snapshots or stops.
fn needs_desktop_worker(method: &str) -> bool {
    matches!(method,
        "create_assistant" | "diagnose_local_engine" | "engine_metadata" | "local_engines" |
        "connect_agent" | "engine_models" | "agent_skills" | "switch_engine" | "recover_session")
}

fn serve_rpc(server: Server, app: App, endpoint: Endpoint) {
    for req in server.incoming_requests() {
        handle_rpc(&app, &endpoint, req, spawn_rpc);
    }
}

type RpcJob = Box<dyn FnOnce() + Send>;

fn spawn_rpc(job: RpcJob) -> std::io::Result<()> {
    std::thread::Builder::new().spawn(job).map(|_| ())
}

fn handle_rpc(
    app: &App,
    endpoint: &Endpoint,
    mut req: tiny_http::Request,
    spawn: impl FnOnce(RpcJob) -> std::io::Result<()>,
) {
    let started = std::time::Instant::now();
    let respond = move |req, result| respond_timed(req, result, started.elapsed());
    let auth = req
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .and_then(|h| h.value.as_str().strip_prefix("Bearer "))
        .unwrap_or("").to_owned();
    let engine = app.tokens.lock().unwrap().get(&auth).cloned();
    let body = if auth != endpoint.token && engine.is_none() {
        Err("连接认证失败".into())
    } else {
        read_rpc(&mut req)
    };
    let request = match body {
        Ok(v) => v,
        Err(e) => {
            respond(req, Err(e));
            return;
        }
    };
    let method = text(&request, "method");
    if engine.is_none() && method == "daemon_exit" {
        if app.installs.busy() {
            return respond(req, Err("正在安装本机引擎".into()));
        }
        // Keep admission closed between checking for work and flushing the
        // response. Returning to the listener could acknowledge a lost turn.
        let db = app.db.lock().unwrap();
        if db.state.members.values().any(|a| {
            a.queue.iter().any(|q| matches!(q.status.as_str(), "sending" | "queued"))
        }) {
            return respond(req, Err("还有待处理回合".into()));
        }
        engine::shutdown_peers();
        respond(req, Ok(json!(true)));
        std::process::exit(0);
    }
    let sensitive = engine.as_deref().filter(|&aid| {
        if aid == channel::COORDINATOR {
            method == "channel_commit" && request["args"]["actions"].as_array().is_some_and(|a|
                a.iter().any(|item| matches!(item["kind"].as_str(), Some("stop" | "start"))))
        } else {
            matches!(method.as_str(),
                "agent_create" | "agent_delete" | "agent_update_profile" | "event_rule_create" |
                "event_rule_update" | "event_emit" | "task_start" | "task_continue" | "task_stop" |
                "task_review" | "memory_update" | "routine_create" | "routine_set_enabled" |
                "routine_edit" | "routine_cancel")
        }
    }).map(str::to_owned);
    let wait = method == "snapshot_wait" && engine.is_none();
    let routine = matches!(method.as_str(), "routine_create" | "routine_set_enabled" | "routine_edit" | "routine_cancel" | "status");
    let probe = engine.is_none() && needs_desktop_worker(&method);
    if sensitive.is_none() && !wait && !routine && !probe {
        // Desktop snapshots, stops and approval decisions need no handler thread.
        return respond(req, app.api(&method, &request["args"], engine.as_deref(), None));
    }

    // Retain the HTTP request until spawn succeeds. Dropping it in a rejected
    // closure would send tiny_http's generic 500 instead of a usable RPC error.
    let app = app.clone();
    let (send, receive) = mpsc::channel();
    let worker = spawn(Box::new(move || {
        let Ok(req) = receive.recv() else { return };
        let args = &request["args"];
        let result = if let Some(aid) = &sensitive {
            app.approve_workspace(aid, &auth, &method, args)
                .and_then(|mode| app.api(&method, args, Some(aid), mode))
        } else if wait {
            app.wait_for_change(args)
        } else {
            app.api(&method, args, engine.as_deref(), None)
        };
        respond(req, result);
    }));
    let req = match worker {
        Ok(()) => match send.send(req) {
            Ok(()) => return,
            Err(error) => error.0,
        },
        Err(error) => {
            eprintln!("无法启动后台请求线程：{error}");
            req
        }
    };
    respond(req, Err("后台资源不足，请稍后重试".into()));
}

fn read_rpc(req: &mut tiny_http::Request) -> Result<Value, String> {
    let mut body = Vec::new();
    req.as_reader()
        .take(2_000_001)
        .read_to_end(&mut body)
        .map_err(|e| e.to_string())?;
    if body.len() > 2_000_000 {
        return Err("请求过大".into());
    }
    serde_json::from_slice(&body).map_err(|e| e.to_string())
}

fn respond_timed(req: tiny_http::Request, result: Result<Value, String>, elapsed: std::time::Duration) {
    let response = match result {
        Ok(v) => json!({"result":v}),
        Err(e) => json!({"error":e}),
    };
    let _ = req.respond(
        Response::from_string(response.to_string())
            .with_header(Header::from_bytes("X-Jelli-Handler-Ms", elapsed.as_millis().to_string()).unwrap())
            .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
    );
}
