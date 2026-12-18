"""End-to-end test for PR 4: isolated cross-Agent tasks, ReadOnly, task config, handoff, cascade stop."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid

from agent_workspace import DAEMON, ROOT, connect_assistant, until


def spy():
    log_path = sys.argv[2]
    tag = sys.argv[3]
    bridge = None
    session_id = f"spy-{tag}-{uuid.uuid4().hex[:8]}"

    def record(event):
        event["tag"] = tag
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(json.dumps(event, ensure_ascii=False) + "\n")

    def call_mcp(name, arguments=None):
        req = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments or {}},
        }
        out = subprocess.check_output(
            [bridge["command"], *bridge["args"]],
            input=json.dumps(req, ensure_ascii=False) + "\n",
            text=True,
        )
        return json.loads(out)["result"]

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rpc = json.loads(line)
        method = rpc.get("method")
        params = rpc.get("params", {})

        def send(**data):
            print(json.dumps({"jsonrpc": "2.0", **data}, ensure_ascii=False), flush=True)

        if method == "initialize":
            result = {
                "protocolVersion": 1,
                "agentCapabilities": {"loadSession": True},
                "authMethods": [],
            }
        elif method == "session/new":
            bridge = (params.get("mcpServers") or [None])[0]
            result = {
                "sessionId": session_id,
                "modes": {
                    "currentModeId": "ask",
                    "availableModes": [
                        {"id": "ask", "name": "Ask"},
                        {"id": "yolo", "name": "Full"},
                    ],
                },
                "models": {
                    "currentModelId": "test",
                    "availableModels": [
                        {"modelId": "test", "name": "Test"},
                        {"modelId": "o3-mini", "name": "o3-mini"},
                    ],
                },
            }
        elif method == "session/load":
            bridge = (params.get("mcpServers") or [None])[0]
            session_id = params.get("sessionId") or session_id
            result = {
                "modes": {
                    "currentModeId": "ask",
                    "availableModes": [
                        {"id": "ask", "name": "Ask"},
                        {"id": "yolo", "name": "Full"},
                    ],
                },
                "models": {
                    "currentModelId": "test",
                    "availableModels": [
                        {"modelId": "test", "name": "Test"},
                        {"modelId": "o3-mini", "name": "o3-mini"},
                    ],
                },
            }
        elif method == "session/prompt":
            text = "\n".join(b.get("text", "") for b in params.get("prompt", []))
            reply = f"{tag} 已收到"
            out = {}
            if "RUN_PR4_DELEGATE|" in text:
                line_cmd = next(l for l in text.splitlines() if "RUN_PR4_DELEGATE|" in l)
                _, proj_a, proj_b = line_cmd.split("RUN_PR4_DELEGATE|", 1)[1].split("|", 1) if False else ("", *line_cmd.split("RUN_PR4_DELEGATE|", 1)[1].split("|", 1))
                t1 = json.loads(call_mcp("task_start", {
                    "target_id": "Mushroom",
                    "title": "只读排查",
                    "goal": "排查性能问题",
                    "model": "o3-mini",
                    "permission": "readonly",
                    "cwd": proj_a,
                })["content"][0]["text"])
                t2 = json.loads(call_mcp("task_start", {
                    "target_id": "Mushroom",
                    "title": "样式优化",
                    "goal": "优化页面布局",
                    "cwd": proj_b,
                })["content"][0]["text"])
                ho = json.loads(call_mcp("task_start", {
                    "target_id": "Mushroom",
                    "title": "独立移交优化",
                    "goal": "完成后直接向用户汇报",
                    "handoff": True,
                })["content"][0]["text"])
                out = {"t1": t1, "t2": t2, "ho": ho}
                reply = "DELEGATED"
            elif "RUN_PR4_CASCADE_AND_CONTINUE|" in text:
                line_cmd = next(l for l in text.splitlines() if "RUN_PR4_CASCADE_AND_CONTINUE|" in l).strip()
                parts = line_cmd.split("RUN_PR4_CASCADE_AND_CONTINUE|", 1)[1].split("|")
                tid, proj_b_path = parts[0].strip(), parts[1].strip()
                stopped = json.loads(call_mcp("task_stop", {
                    "id": tid,
                    "cascade": True,
                })["content"][0]["text"])
                shutil.rmtree(proj_b_path, ignore_errors=True)
                cont = json.loads(call_mcp("task_continue", {
                    "id": tid,
                    "goal": "继续第二轮优化",
                })["content"][0]["text"])
                out = {"stopped": stopped, "cont": cont}
                reply = "STOPPED_AND_CONTINUED"
            record({"text": text, "out": out})
            send(
                method="session/update",
                params={
                    "sessionId": session_id,
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": {"type": "text", "text": reply},
                    },
                },
            )
            result = {"stopReason": "end_turn"}
        elif "id" in rpc:
            result = {}
        else:
            continue
        send(id=rpc["id"], result=result)


def acp_cfg(base, log, name, workspace, tag):
    return {
        **base,
        "name": name,
        "kernel": "custom",
        "workspace": workspace,
        "acp_name": f"Spy-{tag}",
        "acp_command": sys.executable,
        "acp_args": [str(Path(__file__).resolve()), "--spy", str(log), tag],
        "acp_model": "test",
    }


def test():
    with tempfile.TemporaryDirectory(prefix="tidepool-pr4-") as tmp:
        home = Path(tmp)
        log = home / "spy.jsonl"
        log.touch()
        ws_star = home / "ws-star"
        proj_a = home / "proj-a"
        proj_b = home / "proj-b"
        for d in (ws_star, proj_a, proj_b):
            d.mkdir()
        env = {**os.environ, "PERSONAL_HOME": tmp, "PERSONAL_EXTENSION": str(ROOT / "extensions/coordinator.mjs")}
        proc = subprocess.Popen([DAEMON], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def rpc(method, **fields):
            return json.loads(
                subprocess.check_output(
                    [DAEMON, "rpc", method, json.dumps(fields, ensure_ascii=False)],
                    env=env,
                    text=True,
                )
            )

        try:
            until(lambda: (home / "endpoint.json").exists(), "daemon startup", 15)

            def wait_idle(aid, timeout=20):
                try:
                    return until(
                        lambda: (
                            s
                            if (s := rpc("snapshot", agentId=aid))["main_status"] in ("idle", "waiting")
                            and not any(q["status"] in ("queued", "sending") for q in s.get("queue", []))
                            else None
                        ),
                        f"idle {aid}",
                        timeout,
                    )
                except TimeoutError:
                    s = rpc("snapshot", agentId=aid)
                    raise TimeoutError(f"idle {aid}: main_status={s['main_status']} queue={s.get('queue')} tasks={[(t['id'], t['status']) for t in s.get('tasks', [])]}")

            def records(tag):
                return [
                    e
                    for line in log.read_text(encoding="utf-8").splitlines()
                    if line.strip() and (e := json.loads(line))["tag"] == tag
                ]

            def chat_wait(aid, text, tag):
                before = len(records(tag))
                rpc("chat", agentId=aid, id=str(uuid.uuid4()), text=text)
                until(lambda: len(records(tag)) > before, f"reply {tag}", 20)
                return records(tag)[before]

            base = rpc("snapshot")["settings"]
            connect_assistant(rpc, acp_cfg(base, log, "小星", str(ws_star), "STAR"), "小星")
            star_id = rpc("snapshot")["main_agent_id"]
            rpc("set_permission", agentId=star_id, mode="full")

            mush_id = rpc("agent_create", name="Mushroom")["id"]
            rpc("set_permission", agentId=mush_id, mode="full")
            rpc("settings", agentId=mush_id, **acp_cfg(base, log, "Mushroom", str(proj_a), "MUSH"))

            # 1. Delegate two parallel isolated tasks (one ReadOnly + custom model + cwd) + one handoff task
            res = chat_wait(star_id, f"RUN_PR4_DELEGATE|{proj_a}|{proj_b}", "STAR")["out"]
            t1, t2, ho = res["t1"], res["t2"], res["ho"]
            assert t1["session_id"] != t2["session_id"], "parallel cross-Agent tasks must use distinct sessions"
            assert t1["permission"] == "readonly", f"expected readonly, got {t1}"
            assert t1["model"] == "o3-mini", f"expected o3-mini, got {t1}"
            assert ho["handoff"] is True, f"expected handoff=True, got {ho}"

            # Wait for handoff task to finish independently
            until(
                lambda: next(
                    (t for t in rpc("snapshot", agentId=mush_id)["tasks"] if t["id"] == ho["id"] and t["status"] == "completed"),
                    None,
                ),
                "handoff task completion",
                20,
            )
            # Mushroom's main session should have the handoff result summary, NOT t1/t2's prompts
            mush_msgs = rpc("snapshot", agentId=mush_id)["messages"]
            assert any("独立移交任务" in m["text"] for m in mush_msgs), f"missing handoff summary: {mush_msgs}"
            assert not any("排查性能问题" in m["text"] for m in mush_msgs), "t1 prompt leaked into Mushroom main chat"

            # 2. Test cascade stop + continue with missing cwd warning directly via RPC
            stopped = rpc("task_stop", agentId=star_id, id=t2["id"], cascade=True)
            assert stopped["cascade"] is True
            assert stopped["total"] >= 1
            shutil.rmtree(proj_b, ignore_errors=True)
            cont = rpc("task_continue", agentId=star_id, id=t2["id"], goal="继续第二轮优化")
            assert any("原工作目录已不存在" in w for w in cont.get("warnings", [])), f"expected warning, got {cont}"

            # 3. Verify set_permission accepts readonly
            rpc("set_permission", agentId=mush_id, mode="readonly")
            assert rpc("snapshot", agentId=mush_id)["permission_mode"] == "readonly"

            print("PASS isolated cross-Agent tasks, ReadOnly, task config, handoff, and cascade stop end-to-end test")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--spy":
        spy()
    else:
        test()
