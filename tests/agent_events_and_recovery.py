"""End-to-end test for PR 6: event-driven collaboration engine and full daemon restart recovery."""
import json
import os
from pathlib import Path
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
                    "availableModels": [{"modelId": "test", "name": "Test"}],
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
                    "availableModels": [{"modelId": "test", "name": "Test"}],
                },
            }
        elif method == "session/prompt":
            text = "\n".join(b.get("text", "") for b in params.get("prompt", []))
            lines = [l.strip() for l in text.splitlines()]
            reply = f"{tag} OK"
            out = {}
            if any(l == "RUN_PR6_SETUP_AND_EMIT" for l in lines):
                r1 = json.loads(call_mcp("event_rule_create", {
                    "name": "任务完成自动复核",
                    "event_type": "task_completed",
                    "target_id": "墨鱼",
                    "prompt_template": "自动复核任务 {{task_id}}（来源 {{source_agent}}）：{{payload}}",
                })["content"][0]["text"])
                r2 = json.loads(call_mcp("event_rule_create", {
                    "name": "发布就绪通知",
                    "event_type": "deploy.ready",
                    "target_id": "墨鱼",
                    "prompt_template": "收到发布就绪事件：{{payload}}",
                })["content"][0]["text"])
                em1 = json.loads(call_mcp("event_emit", {
                    "event_type": "deploy.ready",
                    "dedup_key": "rel-1.0",
                    "payload": "v1.0.0",
                })["content"][0]["text"])
                em2 = json.loads(call_mcp("event_emit", {
                    "event_type": "deploy.ready",
                    "dedup_key": "rel-1.0",
                    "payload": "v1.0.0",
                })["content"][0]["text"])
                out = {"r1": r1, "r2": r2, "em1": em1, "em2": em2}
                reply = "PR6_RULES_READY"
            elif any(l == "RUN_PR6_AFTER_RESTART" for l in lines):
                rules = json.loads(call_mcp("event_rule_list", {})["content"][0]["text"])
                dup = json.loads(call_mcp("event_emit", {
                    "event_type": "deploy.ready",
                    "dedup_key": "rel-1.0",
                    "payload": "v1.0.0",
                })["content"][0]["text"])
                fresh = json.loads(call_mcp("event_emit", {
                    "event_type": "deploy.ready",
                    "dedup_key": "rel-2.0",
                    "payload": "v2.0.0-after-restart",
                })["content"][0]["text"])
                out = {"rules": rules, "dup": dup, "fresh": fresh}
                reply = "PR6_RESTART_OK"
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
    with tempfile.TemporaryDirectory(prefix="jelli-pr6-") as tmp:
        fixtures = Path(tmp)
        home = fixtures / "data"
        log = fixtures / "spy.jsonl"
        log.touch()
        ws_star = fixtures / "ws-star"
        ws_mush = fixtures / "ws-mush"
        ws_star.mkdir()
        ws_mush.mkdir()
        env = {**os.environ, "JELLI_HOME": str(home), "JELLI_EXTENSION": str(ROOT / "extensions/coordinator.mjs")}

        def start_daemon():
            ep = home / "endpoint.json"
            if ep.exists():
                ep.unlink()
            p = subprocess.Popen([DAEMON], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            until(lambda: ep.exists(), "daemon startup", 15)
            return p

        def rpc(method, **fields):
            return json.loads(
                subprocess.check_output(
                    [DAEMON, "rpc", method, json.dumps(fields, ensure_ascii=False)],
                    env=env,
                    text=True,
                )
            )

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

        proc = start_daemon()
        try:
            base = rpc("snapshot")["settings"]
            connect_assistant(rpc, acp_cfg(base, log, "小星", str(ws_star), "STAR"), "小星")
            star_id = rpc("snapshot")["main_agent_id"]
            rpc("set_permission", agentId=star_id, mode="full")

            mush_id = rpc("agent_create", name="墨鱼")["id"]
            rpc("set_permission", agentId=mush_id, mode="full")
            rpc("settings", agentId=mush_id, **acp_cfg(base, log, "墨鱼", str(ws_mush), "MUSH"))

            # 1. Create event rules + emit custom event with dedup_key
            res1 = chat_wait(star_id, "RUN_PR6_SETUP_AND_EMIT", "STAR")["out"]
            assert res1["em1"]["deduplicated"] is False
            assert len(res1["em1"]["triggered"]) == 1
            assert res1["em2"]["deduplicated"] is True
            until(lambda: any("v1.0.0" in e["text"] and "来源：事件触发" in e["text"] for e in records("MUSH")), "mush triggered by deploy.ready", 20)

            # 2. Built-in task_completed event (via handoff task) automatically triggers 墨鱼
            rpc("task_start", agentId=star_id, target_id="小星", title="冒烟验证", goal="完成冒烟", handoff=True)
            until(lambda: any("自动复核任务" in e["text"] and "task_completed" in e["text"] for e in records("MUSH")), "mush triggered by task_completed", 20)

            # The spy logs receipt before replying. Restarting mid-turn would
            # lock the workspace for review and hold later events in the queue.
            until(lambda: rpc("snapshot", agentId=mush_id)["main_status"] == "idle", "event review committed", 20)

            # A completed event is a blank agent message, not a creation link.
            messages = rpc("snapshot", agentId=mush_id, desktop=True, includeExchanges=True)["snapshot"]["messages"]
            event = next(m for m in messages if m["role"] == "agent"
                         and m["related_agent_id"] == star_id and not m["related_task_id"])
            assert event["status"] == "sent" and not event["text"] and not event.get("agent_created")

            # 3. Full daemon restart recovery on the same JELLI_HOME
            proc.terminate()
            proc.wait(timeout=10)
            proc = start_daemon()

            res2 = chat_wait(star_id, "RUN_PR6_AFTER_RESTART", "STAR")["out"]
            assert res2["rules"]["count"] == 2
            assert res2["dup"]["deduplicated"] is True
            assert res2["fresh"]["deduplicated"] is False
            until(lambda: any("v2.0.0-after-restart" in e["text"] for e in records("MUSH")), "mush triggered after restart", 20)

            print("PASS PR 6 event-driven collaboration & full daemon restart recovery end-to-end test")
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
