"""Deterministic ACP v1 peer for the desktop harness. Never run commands shown in approval cards."""
import json
from pathlib import Path
import subprocess
import sys
import uuid


SUMMARY = "已整理好 **3 个站点** 的水温记录，平均值为 **18.6 °C**。"
CREATE_QUESTION = "帮我创建一个复习助手和一个写作助手。"
EVENT_QUESTION = "发出一条普通事件。"
EVENT_TYPE = "harness.agent-card.notice"
PROGRESS = json.loads((Path(__file__).resolve().parents[1] / "app/task-progress.json").read_text())
REPLIES = {
    "事项进度": "\n\n".join(PROGRESS["updates"]),
    "配置说明": "已将报告导出交给阿青。",
    "委派说明": "已将汇总工作交给阿青。",
    "请示频道": "请在请示频道确认水温汇总范围。",
    "会话": SUMMARY,
    "未读消息": SUMMARY,
    "文件": SUMMARY,
    "交互页面": SUMMARY,
    "已完成": SUMMARY,
    "事项记录": SUMMARY,
    "消息重试": SUMMARY,
}
FILES = ["观测记录.csv", "站点目录.csv", "历史水温.csv"]


def send(**packet):
    print(json.dumps({"jsonrpc": "2.0", **packet}), flush=True)


def chunk(session, text):
    send(method="session/update", params={"sessionId": session, "update": {
        "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}})


def approval_targets(scene, prompt):
    if scene == "三个审批":
        return FILES
    if scene == "超长命令":
        return [" ".join(f"站点-{i}/观测记录.csv" for i in range(1, 49))]
    if scene == "跨会话审批":
        return [FILES[1 if "站点目录" in prompt else 0]]
    if scene in ("单个审批", "审批断线", "任务委派"):
        return FILES[:1]
    return []


def call_tool(server, tool, *, expect_error=False, **arguments):
    if not server:
        raise RuntimeError("缺少示例引擎的 MCP 桥接")
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
               "params": {"name": tool, "arguments": arguments}}
    output = subprocess.check_output([server["command"], *server["args"]],
                                     input=json.dumps(request) + "\n", text=True, timeout=10)
    result = json.loads(output)["result"]
    text = result["content"][0]["text"]
    if bool(result.get("isError")) != expect_error:
        raise RuntimeError(f"{tool}: {text}")
    return text if expect_error else json.loads(text)


def coordinate(server):
    """Use the daemon-provided MCP bridge to answer the single sample question."""
    context = call_tool(server, "channel_context")
    if context["pending"]:
        action = {"kind": "answer", "question_id": context["pending"][0]["question_id"],
                  "text": context["current"]["text"]}
    else:
        action = {"kind": "say", "text": "收到，已记录你的要求。"}
    call_tool(server, "channel_commit", actions=[action])


def serve(scene):
    pending = set()
    turn = None
    accepted = True
    for line in sys.stdin:
        rpc = json.loads(line)
        method = rpc.get("method")
        params = rpc.get("params", {})
        key = rpc.get("id")
        if method == "initialize":
            result = {"protocolVersion": 1, "agentCapabilities": {"loadSession": True}, "authMethods": []}
        elif method in ("session/new", "session/load"):
            # Discovery opens without MCP servers. Fail before dispatch to confirm non-delivery.
            if params.get("mcpServers"):
                if scene == "执行失败":
                    send(id=key, error={"code": -32603, "message": "文件不存在，无法读取。"})
                    continue
                if scene == "消息重试" and (Path(params["cwd"]) / ".harness-offline").is_file():
                    send(id=key, error={"code": -32603, "message": "网络连接已断开"})
                    continue
            channel = next((s for s in params.get("mcpServers", []) if s.get("name") == "jelli"
                            and s.get("args") and Path(s["args"][-1]).name == "channel-mcp"), None)
            workspace = next((s for s in params.get("mcpServers", []) if s.get("name") == "jelli" and s != channel), None)
            session = params.get("sessionId") or str(uuid.uuid4())
            first = method == "session/new"
            result = {"sessionId": session,
                      "models": {"availableModels": [{"modelId": "sample", "name": "Sample"}],
                                 "currentModelId": "sample"},
                      "modes": {"availableModes": [{"id": m, "name": m} for m in ("ask", "full-access")],
                                "currentModeId": "ask"}}
        elif method in ("session/set_mode", "session/set_model"):
            result = {}
        elif method == "session/prompt":
            turn = key
            active = scene if first else None
            first = False
            if scene == "请示频道" and channel:
                coordinate(channel)
                send(id=turn, result={"stopReason": "end_turn"})
                turn = None
                continue
            if scene == "创建助手":
                prompt = params["prompt"][-1]["text"]
                if prompt == CREATE_QUESTION:
                    for name in ("复习助手", "写作助手"):
                        call_tool(workspace, "agent_create", name=name)
                    error = call_tool(workspace, "agent_create", name="复习助手", expect_error=True)
                    if "已有同名 Agent" not in error:
                        raise RuntimeError(error)
                    chunk(session, "已经创建好了，你可以继续在这里聊天。")
                elif prompt == EVENT_QUESTION:
                    emitted = call_tool(workspace, "event_emit", event_type=EVENT_TYPE,
                                        dedup_key="ordinary-event", payload="普通事件")
                    if len(emitted["triggered"]) != 1:
                        raise RuntimeError("普通事件没有触发预期规则")
                    chunk(session, "普通事件已发出。")
                else:
                    chunk(session, "普通事件已处理。")
                send(id=turn, result={"stopReason": "end_turn"})
                turn = None
                continue
            if active == "事项记录":
                call_tool(workspace, "present_files", files=[{"path": sys.argv[2]}])
            if active in ("正在思考", "正在等待", "执行中", "已停止"):
                continue
            files = approval_targets(active, params["prompt"][-1]["text"])
            if files:
                chunk(session, "需要你确认后才能读取观测记录。")
                accepted = True
                for index, filename in enumerate(files):
                    request = f"read-{key}-{index}"
                    pending.add(request)
                    send(id=request, method="session/request_permission", params={
                        "sessionId": session,
                        "toolCall": {"toolCallId": request, "title": "cat " + filename, "kind": "read"},
                        "options": [{"kind": kind, "optionId": kind, "name": label}
                                    for kind, label in (("allow_once", "允许一次"), ("reject_once", "拒绝"))]})
                continue
            if scene == "未读消息" and not active:
                prompt = params["prompt"][-1]["text"]
                chunk(session, "北岸水温为 18.2 °C。" if "北岸" in prompt else "南岸水温为 19.0 °C。")
                send(id=key, result={"stopReason": "end_turn"})
                turn = None
                continue
            chunk(session, REPLIES.get(active, "收到，已记录你的要求。"))
            result = {"stopReason": "end_turn"}
            turn = None
        elif method == "session/cancel":
            if turn is not None:
                send(id=turn, result={"stopReason": "cancelled"})
                pending.clear()
                turn = None
            continue
        elif method is None and key in pending:
            pending.remove(key)
            accepted = accepted and rpc.get("result", {}).get("outcome", {}).get("optionId") == "allow_once"
            if pending:
                continue
            chunk(session, "\n\n" + (SUMMARY if accepted else "已取消读取。"))
            send(id=turn, result={"stopReason": "end_turn"})
            turn = None
            continue
        else:
            if method and key is not None:
                send(id=key, error={"code": -32601, "message": "Unsupported ACP method"})
            continue
        send(id=key, result=result)


if __name__ == "__main__":
    serve(sys.argv[1])
