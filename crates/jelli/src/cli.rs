use super::{engine::tools, ensure_daemon, id, request, required};
use clap::{Arg, ArgAction, ArgGroup, ArgMatches, Command};
use serde_json::{Value, json};
use std::{
    env,
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn option(name: &'static str) -> Arg {
    Arg::new(name).long(name)
}
fn options(mut cmd: Command, names: &'static str) -> Command {
    for name in names.split_whitespace() {
        cmd = cmd.arg(option(name))
    }
    cmd
}
fn parser() -> Command {
    let mut cmd = Command::new("jelli").bin_name("jelli")
        .subcommand_required(true)
        .arg(option("workspace").global(true))
        .arg(option("request-id").global(true))
        .arg(option("json").action(ArgAction::SetTrue).global(true))
        .arg(option("timeout").default_value("60").global(true));
    for name in ["status", "doctor", "mcp-config", "mcp"] {
        cmd = cmd.subcommand(Command::new(name))
    }
    for (group, ops) in [
        ("agents", "list show create edit"),
        ("sessions", "list start send read wait stop"),
        ("tasks", "list start read continue review stop"),
        (
            "schedules",
            "list show create edit pause resume cancel test history",
        ),
        ("events", "list watch"),
    ] {
        let mut sub = Command::new(group).subcommand_required(true);
        for op in ops.split_whitespace() {
            let mut p = Command::new(op);
            if !matches!(op, "list" | "start" | "create" | "watch") {
                p = p.arg(Arg::new("id").required(true))
            }
            if matches!(op, "list" | "start" | "create") || group == "tasks" {
                p = p.arg(option("agent"))
            }
            p = match (group, op) {
                ("agents", "create" | "edit") => options(p, "kernel directory command args")
                    .arg(option("name").required(op == "create")),
                ("sessions", "start" | "send") => p.arg(Arg::new("text").required(op == "send")),
                ("sessions", "read" | "wait") => p.arg(option("after")),
                ("events", _) => options(p, "after session task schedule"),
                ("tasks", "start") => options(p, "target worktree")
                    .arg(option("title").required(true))
                    .arg(option("goal").required(true)),
                ("tasks", "continue") => p.arg(option("goal").required(true)),
                ("tasks", "review") => p
                    .arg(option("summary").required(true))
                    .arg(option("revision").required(true))
                    .arg(option("turn").required(true))
                    .arg(option("evidence").action(ArgAction::Append).required(true))
                    .arg(option("accept").action(ArgAction::SetTrue))
                    .arg(option("question"))
                    .group(
                        ArgGroup::new("decision")
                            .args(["accept", "question"])
                            .required(true),
                    ),
                ("schedules", "create" | "edit") => {
                    if op == "edit" {
                        p = p.arg(option("version"))
                    }
                    options(p, "title timezone in at daily weekly weekdays mode prompt")
                        .group(
                            ArgGroup::new("when")
                                .args(["in", "at", "daily", "weekly"])
                                .required(op == "create"),
                        )
                        .group(
                            ArgGroup::new("instruction")
                                .args(["prompt"])
                                .required(op == "create"),
                        )
                }
                ("schedules", "list") => p,
                ("schedules", _) => p.arg(option("version")),
                _ => p,
            };
            sub = sub.subcommand(p);
        }
        cmd = cmd.subcommand(sub);
    }
    cmd
}
fn get<'a>(m: &'a ArgMatches, k: &str) -> Option<&'a str> {
    m.try_get_one::<String>(k)
        .ok()
        .flatten()
        .map(String::as_str)
}
fn find(rows: Value, key: &str, value: &Value) -> Result<Value> {
    Ok(rows
        .as_array()
        .and_then(|v| v.iter().find(|r| r[key] == *value))
        .ok_or("未找到指定记录")?
        .clone())
}
fn restricted() -> bool {
    [
        "JELLI_ENGINE",
        "JELLI_ENGINE_TOKEN",
        "JELLI_ENDPOINT",
        "JELLI_KERNEL",
    ]
    .iter()
    .any(|k| jelli::env_os(k).is_some())
}
fn rpc(method: &str, mut data: Value) -> Result<Value> {
    data.as_object_mut().unwrap().retain(|_, v| !v.is_null());
    if restricted() {
        if jelli::env_os("JELLI_ENGINE_TOKEN").is_none()
            || jelli::env_os("JELLI_ENDPOINT").is_none()
        {
            return Err("请使用本回合的 Jelli 工具".into());
        }
        return tools::call(method, data);
    }
    Ok(request(method, data)?)
}
fn write(m: &ArgMatches, method: &str, mut data: Value) -> Result<Value> {
    data["request_id"] = json!(get(m, "request-id"));
    rpc(method, data)
}
fn agents(op: &str, m: &ArgMatches) -> Result<Value> {
    let arg = |k| get(m, k);
    let agent = if op == "edit" {
        arg("id")
    } else {
        arg("agent")
    };
    if matches!(op, "list" | "show") {
        let rows = rpc("agent_list", json!({}))?;
        return if op == "list" {
            Ok(rows)
        } else {
            find(rows, "id", &json!(arg("id")))
        };
    }
    let directory = arg("directory").map(std::path::absolute).transpose()?;
    let args = arg("args")
        .map(serde_json::from_str::<Vec<String>>)
        .transpose()?;
    let initial = json!({"group":"agents","op":op,"agent":agent,"name":arg("name"),"kernel":arg("kernel"),"directory":directory,"command":arg("command"),"args":args});
    if op == "create"
        && let Some(key) = arg("request-id")
    {
        let receipt = rpc(
            "setup_receipt",
            json!({"agentId":agent,"request_id":key,"initial_args":initial}),
        )?;
        if !receipt.is_null() {
            return Ok(receipt);
        }
    }
    let view = rpc("snapshot", json!({"agentId":agent}))?;
    if op == "create" && view["setup"] == "ready" {
        if arg("command").is_some() || directory.is_some() || args.is_some() {
            return Err("新助手沿用当前配置，请创建后用 edit 修改目录或指令".into());
        }
        return write(
            m,
            "agent_create",
            json!({"agentId":agent,"name":arg("name"),"kernel":arg("kernel")}),
        );
    }
    let mut cfg = view["settings"].clone();
    cfg["agentId"] = view["selected_agent_id"].clone();
    for (name, key) in [
        ("name", "name"),
        ("kernel", "kernel"),
        ("directory", "workspace"),
        ("command", "acp_command"),
        ("args", "acp_args"),
    ] {
        if !initial[name].is_null() {
            cfg[key] = initial[name].clone()
        }
    }
    if arg("command").is_some() && arg("name").is_some() {
        cfg["acp_name"] = initial["name"].clone()
    }
    if op == "create" {
        cfg["connection"] = rpc("connect_agent", cfg.clone())?;
        cfg["initial_args"] = initial;
        write(m, "complete_setup", cfg.clone())?;
    } else {
        write(m, "settings", cfg.clone())?;
    }
    find(rpc("agent_list", json!({}))?, "id", &cfg["agentId"])
}
fn schedules(op: &str, m: &ArgMatches) -> Result<Value> {
    let arg = |k| get(m, k);
    let mut data = json!({"agentId":arg("agent")});
    if op == "list" {
        data["all"] = json!(arg("agent").is_none());
        return rpc("routine_list", data);
    }
    if op != "create" {
        let row = find(
            rpc("routine_list", json!({"all":true}))?,
            "id",
            &json!(arg("id")),
        )?;
        if matches!(op, "show" | "test") {
            return Ok(row);
        }
        if op == "history" {
            return Ok(row["history"].clone());
        }
        let version = arg("version").map(str::parse::<u64>).transpose()?;
        data = json!({"id":arg("id"),"agentId":row["agent_id"],"version":version.map_or_else(||row["version"].clone(),Value::from),"implicit_version":version.is_none()});
        if matches!(op, "pause" | "resume") {
            data["enabled"] = json!(op == "resume");
            return write(m, "routine_set_enabled", data);
        }
        if op == "cancel" {
            return write(m, "routine_cancel", data);
        }
    }
    if let Some(delay) = arg("in") {
        let scale = match delay.as_bytes().last() {
            Some(b's') => 1,
            Some(b'm') => 60,
            Some(b'h') => 3600,
            Some(b'd') => 86400,
            _ => return Err("使用 30s、30m、2h 或 1d".into()),
        };
        data["in_seconds"] = json!(
            delay[..delay.len() - 1]
                .parse::<u64>()?
                .checked_mul(scale)
                .ok_or("时间过长")?
        );
        data["frequency"] = json!("once");
        data["weekdays"] = json!([]);
    }
    for key in ["daily", "weekly", "at"] {
        if let Some(time) = arg(key) {
            data["time"] = json!(time);
            data["frequency"] = json!(if key == "at" { "once" } else { key });
            data["weekdays"] = json!([])
        }
    }
    if let Some(days) = arg("weekdays") {
        data["weekdays"] = json!(
            days.split(',')
                .map(str::parse::<u8>)
                .collect::<std::result::Result<Vec<_>, _>>()?
        )
    }
    if let Some(prompt) = arg("prompt") {
        data["prompt"] = json!(prompt);
        if op == "create" {
            data["title"] = json!(prompt.chars().take(60).collect::<String>())
        }
    }
    for key in ["title", "timezone", "mode"] {
        if let Some(v) = arg(key) {
            data[key] = json!(v)
        }
    }
    write(m, &format!("routine_{op}"), data)
}
fn tasks(op: &str, m: &ArgMatches) -> Result<Value> {
    let arg = |k| get(m, k);
    let mut data = json!({"agentId":arg("agent"),"id":arg("id"),"title":arg("title"),"goal":arg("goal"),"target_id":arg("target"),"worktree":arg("worktree")});
    if matches!(op, "list" | "read") {
        return rpc("task_read", data);
    }
    if op == "review" {
        data["requirements_revision"] = json!(arg("revision").unwrap().parse::<u64>()?);
        data["worker_request_id"] = json!(arg("turn"));
        data["summary"] = json!(arg("summary"));
        data["accept"] = json!(m.get_flag("accept"));
        data["question"] = json!(arg("question"));
        data["evidence"] = json!(
            m.get_many::<String>("evidence")
                .unwrap()
                .collect::<Vec<_>>()
        );
    }
    write(m, &format!("task_{op}"), data)
}
fn sessions(op: &str, m: &ArgMatches, deadline: Instant) -> Result<Value> {
    let rows = rpc("sessions", json!({}))?;
    let agent = get(m, "agent");
    if op == "list" {
        return Ok(Value::Array(
            rows.as_array()
                .unwrap()
                .iter()
                .filter(|v| agent.is_none() || v["agent_id"] == json!(agent))
                .cloned()
                .collect(),
        ));
    }
    let mut row = if op == "start" {
        let aid = match agent {
            Some(s) => json!(s),
            None => rpc("snapshot", json!({}))?["main_agent_id"].clone(),
        };
        find(rows, "agent_id", &aid)?
    } else {
        find(rows, "session_id", &json!(get(m, "id")))?
    };
    let sid = required(&row, "session_id")?;
    let mut target = json!({"session_id":sid,"agentId":row["agent_id"]});
    if op == "stop" {
        return write(m, "main_stop", target);
    }
    if matches!(op, "start" | "send") {
        if let Some(msg) = get(m, "text") {
            let mid = get(m, "request-id").map_or_else(id, |key| {
                Uuid::new_v5(&Uuid::NAMESPACE_URL, format!("{sid}{key}").as_bytes()).to_string()
            });
            target["id"] = json!(mid);
            target["text"] = json!(msg);
            write(m, "chat", target)?;
            row["message_id"] = json!(mid)
        }
        return Ok(row);
    }
    let after = get(m, "after").unwrap_or("0").parse::<u64>()?;
    loop {
        let result = rpc("sessions", json!({"session_id":sid,"after":after}))?;
        if op == "read" || result["busy"] != true {
            return Ok(result);
        }
        if Instant::now() >= deadline {
            return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "等待超时").into());
        }
        thread::sleep(Duration::from_millis(300));
    }
}
fn emit(value: &Value, compact: bool) {
    if compact {
        println!("{value}")
    } else {
        println!("{value:#}")
    }
}
fn run(args: &ArgMatches) -> Result<Option<Value>> {
    if let Some(path) = get(args, "workspace") {
        let dir = match path.strip_prefix("~/") {
            Some(rest) => env::home_dir().ok_or("Missing home directory")?.join(rest),
            None => std::path::absolute(path)?,
        };
        if jelli::env_os("JELLI_HOME").as_deref() != Some(dir.as_os_str()) {
            let mut command = std::process::Command::new(env::current_exe()?);
            command
                .args(env::args_os().skip(1))
                .env("JELLI_HOME", &dir)
                .env("PERSONAL_HOME", dir);
            #[cfg(unix)]
            return Err(std::os::unix::process::CommandExt::exec(&mut command).into());
            #[cfg(windows)]
            std::process::exit(command.status()?.code().unwrap_or(1));
        }
    }
    let (group, g) = args.subcommand().unwrap();
    if group == "mcp-config" {
        return Ok(Some(
            json!({"mcpServers":{"jelli":{"command":env::current_exe()?,"args":["cli","mcp"]}}}),
        ));
    }
    if group == "mcp" {
        if !["JELLI_ENGINE_TOKEN", "JELLI_ENDPOINT"]
            .iter()
            .all(|k| jelli::env_var(k).is_ok_and(|s| !s.is_empty()))
        {
            return Err("MCP 需要继承活动回合的临时凭据".into());
        }
        tools::mcp(None)?;
        return Ok(None);
    }
    if !restricted() {
        ensure_daemon()?
    }
    let deadline = Instant::now()
        .checked_add(Duration::try_from_secs_f64(
            get(args, "timeout").unwrap().parse()?,
        )?)
        .ok_or("无效时间")?;
    let (op, m) = g.subcommand().unwrap_or(("", g));
    Ok(Some(match group {
        "status" | "doctor" => {
            let mut state = rpc("status", json!({}))?;
            if group == "doctor" {
                state["engines"] = rpc("discover_agents", json!({}))?
            }
            state
        }
        "agents" => agents(op, m)?,
        "tasks" => tasks(op, m)?,
        "schedules" => schedules(op, m)?,
        "sessions" => sessions(op, m, deadline)?,
        "events" => {
            let mut cursor = get(m, "after").unwrap_or("0").parse::<u64>()?;
            loop {
                let rows = rpc(
                    "events",
                    json!({"after":cursor,"session_id":get(m,"session"),"task_id":get(m,"task"),"schedule_id":get(m,"schedule")}),
                )?;
                if op == "list" {
                    return Ok(Some(rows));
                }
                let rows = rows.as_array().ok_or("无效事件")?;
                for row in rows {
                    cursor = row["cursor"].as_u64().ok_or("无效游标")?;
                    emit(row, args.get_flag("json"))
                }
                if Instant::now() >= deadline {
                    return Ok(None);
                }
                if rows.len() < 500 {
                    thread::sleep(Duration::from_millis(400))
                }
            }
        }
        _ => unreachable!(),
    }))
}
pub fn main() -> Result<()> {
    let args = parser().get_matches_from(env::args_os().skip(1));
    match run(&args) {
        Ok(Some(value)) => emit(&value, args.get_flag("json")),
        Ok(None) => {}
        Err(e) => {
            emit(&json!({"error":e.to_string()}), args.get_flag("json"));
            std::process::exit(
                if e.downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::TimedOut)
                {
                    124
                } else {
                    1
                },
            );
        }
    }
    Ok(())
}
