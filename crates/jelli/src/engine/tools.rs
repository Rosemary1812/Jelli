use super::*;
#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream as Stream};
#[cfg(windows)]
use std::fs::File as Stream;
#[cfg(windows)]
mod pipe;
#[cfg(windows)]
pub use pipe::bridge;
use std::sync::LazyLock;
fn schema(channel: bool) -> Value {
    let raw = if channel {
        include_str!("../../../../extensions/channel-tools.json")
    } else {
        include_str!("../../../../extensions/tools.json")
    };
    serde_json::from_str(raw).unwrap()
}
pub fn is_channel() -> bool {
    jelli::env_os("JELLI_CHANNEL_PROMPT").is_some()
}
pub static SCHEMA: LazyLock<Value> = LazyLock::new(|| schema(is_channel()));
// External engines receive only the private socket path, not adapter credentials.
pub fn socket_name() -> &'static str {
    if is_channel() { "channel-mcp" } else { "mcp" }
}
pub fn call(method: &str, args: Value) -> Result<Value> {
    let url = jelli::env_var("JELLI_ENDPOINT")?;
    let address = url
        .strip_prefix("http://")
        .and_then(|s| s.strip_suffix("/rpc"))
        .ok_or("无效的工作区地址")?;
    let endpoint = jelli::Endpoint {
        address: address.into(),
        token: jelli::env_var("JELLI_ENGINE_TOKEN")?,
    };
    Ok(jelli::call_with_timeout(
        &endpoint,
        method,
        args,
        Duration::from_secs(300),
    )?)
}
fn tool_name(name: &str) -> &str {
    for prefix in ["mcp__jelli__", "mcp__personal__", "mcp__tidepool__"] {
        if let Some(tool) = name.strip_prefix(prefix) {
            return tool;
        }
    }
    name
}

#[test]
fn accepts_only_known_mcp_namespaces() {
    for name in [
        "agent_list",
        "mcp__jelli__agent_list",
        "mcp__personal__agent_list",
        "mcp__tidepool__agent_list",
    ] {
        assert_eq!(tool_name(name), "agent_list");
    }
    assert_eq!(tool_name("mcp__other__agent_list"), "mcp__other__agent_list");
}

fn invoke(params: &Value, report: bool) -> Result<String> {
    let name = required(params, "name")?;
    let name = tool_name(&name);
    if !items(&SCHEMA).any(|t| t["name"] == name) {
        return Err("未知的 Jelli 工具".into());
    }
    if report {
        emit(json!({"type":"tool_execution_start","toolName":name}));
    }
    Ok(call(name, params.get("arguments").cloned().unwrap_or(json!({})))?.to_string())
}
pub(super) fn dynamic(tx: mpsc::Sender<Event>, rid: Value, p: Value) {
    thread::spawn(move || {
        let result = invoke(&json!({"name":p["tool"],"arguments":p["arguments"]}), true);
        let (ok, items) = match result {
            Ok(raw) => {
                if let Ok(mut parsed) = serde_json::from_str::<Value>(&raw)
                    && let Some(img) = parsed.as_object_mut().and_then(|o| o.remove("_mcp_image"))
                    && let (Some(data), Some(mime)) = (img["data"].as_str(), img["mimeType"].as_str())
                {
                    (
                        true,
                        vec![
                            json!({"type":"inputText","text":parsed.to_string()}),
                            json!({"type":"inputImage","imageUrl":format!("data:{mime};base64,{data}")}),
                        ],
                    )
                } else {
                    (true, vec![json!({"type":"inputText","text":raw})])
                }
            }
            Err(e) => (false, vec![json!({"type":"inputText","text":e.to_string()})]),
        };
        let _ = tx.send(Event::Tool(
            json!({"id":rid,"result":{"success":ok,"contentItems":items}}),
        ));
    });
}
pub fn server(address: &Path) -> Result<Value> {
    Ok(json!({"command":env::current_exe()?,"args":["bridge",address]}))
}
fn handle(mut socket: Stream) -> Result<()> {
    let mut line = String::new();
    BufReader::new(&socket).read_line(&mut line)?;
    let result = match invoke(&serde_json::from_str(&line)?, true) {
        Ok(s) => json!({"text":s}),
        Err(e) => json!({"error":e.to_string()}),
    };
    writeln!(socket, "{result}")?;
    Ok(())
}
#[cfg(unix)]
pub fn bridge() -> Result<tempfile::TempDir> {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::Builder::new()
        .prefix("jelli-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")?;
    let listener = UnixListener::bind(dir.path().join(socket_name()))?;
    thread::Builder::new().spawn(move || {
        for socket in listener.incoming().map_while(std::result::Result::ok) {
            if let Err(error) = thread::Builder::new().spawn(move || {
                let _ = handle(socket);
            }) {
                eprintln!("无法启动工具请求线程：{error}");
            }
        }
    })?;
    Ok(dir)
}
fn forward(address: Option<&Path>, params: &Value) -> Result<String> {
    let Some(address) = address else {
        return invoke(params, false);
    };
    #[cfg(unix)]
    let result: Value = {
        let mut socket = Stream::connect(address)?;
        socket.set_read_timeout(Some(Duration::from_secs(310)))?;
        writeln!(socket, "{params}")?;
        serde_json::from_reader(socket)?
    };
    #[cfg(windows)]
    let result = pipe::request(address, params)?;
    if let Some(e) = result["error"].as_str() {
        return Err(e.into());
    }
    Ok(text(&result, "text"))
}
pub fn mcp(address: Option<&Path>) -> Result<()> {
    for line in io::stdin().lines() {
        let v: Value = serde_json::from_str(&line?)?;
        if v.get("id").is_none() {
            continue;
        }
        let p = &v["params"];
        let mut reply = json!({"jsonrpc":"2.0","id":v["id"]});
        reply["result"] = match field(&v, "method") {
            "initialize" => {
                json!({"protocolVersion":p["protocolVersion"],"capabilities":{"tools":{}},"serverInfo":{"name":"jelli","version":"1"}})
            }
            "ping" => json!({}),
            "tools/list" => {
                let tools = match address {
                    Some(path) => schema(path.ends_with("channel-mcp")),
                    None => SCHEMA.clone(),
                };
                json!({"tools":tools})
            }
            "tools/call" => {
                let r = forward(address, p);
                match r {
                    Ok(raw) => {
                        let mut content = Vec::new();
                        if let Ok(mut parsed) = serde_json::from_str::<Value>(&raw)
                            && let Some(img) = parsed.as_object_mut().and_then(|o| o.remove("_mcp_image"))
                            && let (Some(data), Some(mime)) = (img["data"].as_str(), img["mimeType"].as_str())
                        {
                            content.push(json!({"type": "text", "text": parsed.to_string()}));
                            content.push(json!({"type": "image", "data": data, "mimeType": mime}));
                        } else {
                            content.push(json!({"type": "text", "text": raw}));
                        }
                        json!({"isError": false, "content": content})
                    }
                    Err(e) => json!({"isError": true, "content": [{"type": "text", "text": e.to_string()}]}),
                }
            }
            _ => {
                reply["error"] = json!({"code":-32601,"message":"Unknown MCP method"});
                emit(reply);
                continue;
            }
        };
        emit(reply);
    }
    Ok(())
}

#[test]
fn channel_and_regular_roles_have_disjoint_tools() {
    let channel = schema(true);
    let names: Vec<_> = items(&channel).map(|t| field(t, "name")).collect();
    assert_eq!(names, ["channel_context", "channel_commit"]);
    let regular = schema(false);
    assert!(!items(&regular).any(|t| names.contains(&field(t, "name"))));
    let ask = items(&regular).find(|t| t["name"] == "task_ask").unwrap();
    assert_eq!(ask["inputSchema"]["properties"]["channel"]["type"], "boolean");
}
