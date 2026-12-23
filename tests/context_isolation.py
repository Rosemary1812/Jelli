"""End-to-end context isolation regression test against the real daemon and local ACP spy."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

from agent_workspace import DAEMON, ROOT, connect_assistant, until


def spy():
    mode = sys.argv[2]
    log_path = sys.argv[3]
    tag = sys.argv[4]
    bridge = None
    session_id = f"spy-{tag}-{uuid.uuid4().hex[:8]}"

    def record(event):
        event["tag"] = tag
        event["mode"] = mode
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
            assert not any(k.startswith(("JELLI_", "PERSONAL_", "TIDEPOOL_")) for k in os.environ if k not in ("JELLI_ENGINE", "TIDEPOOL_ENGINE"))
            result = {
                "protocolVersion": 1,
                "agentCapabilities": {"loadSession": mode == "resumable"},
                "authMethods": [],
            }
        elif method in ("session/new", "session/load"):
            if method == "session/load":
                session_id = params.get("sessionId", session_id)
            if not params.get("mcpServers"):
                send(
                    id=rpc["id"],
                    result={
                        "sessionId": "probe",
                        "models": {
                            "availableModels": [{"modelId": "test", "name": "Test"}],
                            "currentModelId": "test",
                        },
                    },
                )
                continue
            bridge = params["mcpServers"][0]
            result = {
                "sessionId": session_id,
                "models": {
                    "availableModels": [{"modelId": "test", "name": "Test"}],
                    "currentModelId": "test",
                },
                "modes": {
                    "availableModes": [
                        {"id": "ask", "name": "ask"},
                        {"id": "full-access", "name": "full-access"},
                    ],
                    "currentModeId": "full-access",
                },
            }
        elif method in ("session/set_mode", "session/set_model"):
            result = {}
        elif method == "session/prompt":
            prompts = [p.get("text", "") for p in params.get("prompt", [])]
            system_text = prompts[0] if prompts else ""
            user_text = prompts[-1] if prompts else ""
            tools = {}

            if "ACT:MEM_SET:" in user_text:
                val = re.search(r"ACT:MEM_SET:(\S+)", user_text).group(1)
                cur = json.loads(call_mcp("memory_read")["content"][0]["text"])
                tools["memory_update"] = call_mcp(
                    "memory_update",
                    {"revision": cur["revision"], "content": f"# 记忆\n\n- {val}\n"},
                )

            if "ACT:CALL_TOOLS" in user_text:
                tools["agent_list"] = call_mcp("agent_list")
                tools["task_read"] = call_mcp("task_read")
                tools["memory_read"] = call_mcp("memory_read")
                tools["routine_list"] = call_mcp("routine_list")

            if "ACT:TRY_BG_MUTATE" in user_text:
                cur = json.loads(call_mcp("memory_read")["content"][0]["text"])
                tools["bg_memory_update"] = call_mcp(
                    "memory_update",
                    {"revision": cur["revision"], "content": "# 记忆\n\n- BG_POLLUTED\n"},
                )
                tools["bg_routine_create"] = call_mcp(
                    "routine_create",
                    {"title": "bad", "frequency": "once", "in_seconds": 60, "prompt": "hi"},
                )

            if "ACT:PRESENT_INTERNAL:" in user_text:
                path = re.search(r"ACT:PRESENT_INTERNAL:(\S+)", user_text).group(1)
                tools["present_internal"] = call_mcp("present_files", {"files": [{"path": path}]})

            if "ACT:BG:" in user_text:
                goal = re.search(r"ACT:BG:(\S+)", user_text).group(1)
                tools["bg_start"] = call_mcp("task_start", {"title": "bg", "goal": goal})

            if "ACT:DELEG:" in user_text and "事项报告" not in user_text:
                m = re.search(r"ACT:DELEG:([^:\s]+):(\S+)", user_text)
                tools["deleg_start"] = call_mcp(
                    "task_start", {"title": "deleg", "goal": m.group(2), "target_id": m.group(1)}
                )

            if "ACT:SLEEP:" in user_text:
                time.sleep(float(re.search(r"ACT:SLEEP:([0-9.]+)", user_text).group(1)))

            m = re.search(r"ACT:REPLY:(\S+)", user_text)
            reply = m.group(1) if m else "OK"
            record({
                "event": "session/prompt",
                "sessionId": params.get("sessionId"),
                "system_text": system_text,
                "user_text": user_text,
                "tools": tools,
            })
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
        else:
            result = {}

        if "id" in rpc:
            send(id=rpc["id"], result=result)


def extract_section(system_text, tag):
    start = system_text.find(f"<{tag}>\n")
    assert start != -1, f"missing <{tag}> in system_text"
    start += len(f"<{tag}>\n")
    end = system_text.find(f"\n</{tag}>", start)
    assert end != -1, f"missing </{tag}> in system_text"
    return system_text[start:end]


def extract_context(system_text):
    return {
        "agents": json.loads(extract_section(system_text, "workspace_agents")),
        "recent_messages": json.loads(extract_section(system_text, "recent_messages")),
    }


def test():
    with tempfile.TemporaryDirectory(prefix="jelli-isolation-") as tmp:
        home = Path(tmp)
        log = home / "spy.jsonl"
        log.touch()
        env = {**os.environ, "JELLI_HOME": tmp, "JELLI_EXTENSION": str(ROOT / "extensions/coordinator.mjs")}
        proc = subprocess.Popen([DAEMON], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def rpc(method, **fields):
            return json.loads(
                subprocess.check_output(
                    [DAEMON, "rpc", method, json.dumps(fields, ensure_ascii=False)],
                    env=env,
                    text=True,
                )
            )

        def prompts(tag=None):
            rows = [json.loads(l) for l in log.read_text(encoding="utf-8").splitlines() if l.strip()]
            return [r for r in rows if r["event"] == "session/prompt" and (tag is None or r["tag"] == tag)]

        def wait_idle(agent_id, min_prompts=None, tag=None):
            def ready():
                s = rpc("snapshot", agentId=agent_id)
                if s["error"]:
                    raise RuntimeError(s["error"])
                if s["main_status"] != "idle":
                    return False
                if min_prompts is not None and len(prompts(tag)) < min_prompts:
                    return False
                return s
            return until(ready, f"idle {agent_id}", 30)

        def chat_wait(agent_id, text, tag):
            before = len(prompts(tag))
            rpc("chat", agentId=agent_id, id=str(uuid.uuid4()), text=text)
            return wait_idle(agent_id, min_prompts=before + 1, tag=tag)

        def acp_cfg(base, name, ws, mode, tag):
            return {
                **base,
                "name": name,
                "kernel": "custom",
                "workspace": ws,
                "acp_name": f"Spy-{tag}",
                "acp_command": sys.executable,
                "acp_args": [str(Path(__file__).resolve()), "spy", mode, str(log), tag],
                "acp_model": "test",
            }

        try:
            until(lambda: (home / "endpoint.json").exists(), "daemon startup", 15)
            ws_a, ws_b, ws_c = (home / "ws-a", home / "ws-b", home / "ws-c")
            for d in (ws_a, ws_b, ws_c):
                d.mkdir()
            base = rpc("snapshot")["settings"]
            connect_assistant(rpc, acp_cfg(base, "AgentA", str(ws_a), "resumable", "A"), "AgentA")
            aid = rpc("snapshot")["main_agent_id"]
            rpc("set_permission", agentId=aid, mode="full")

            bid = rpc("agent_create", name="AgentB")["id"]
            rpc("set_permission", agentId=bid, mode="full")
            rpc("settings", agentId=bid, **acp_cfg(base, "AgentB", str(ws_b), "fresh", "B"))

            cid = rpc("agent_create", name="AgentC")["id"]
            rpc("set_permission", agentId=cid, mode="full")
            rpc("settings", agentId=cid, **acp_cfg(base, "AgentC", str(ws_c), "resumable", "C"))

            # 1. Never-collaborating A/B/C: zero cross-agent leakage & 1x message delivery
            chat_wait(bid, "CANARY_B_USER ACT:MEM_SET:CANARY_B_MEM ACT:REPLY:CANARY_B_REPLY", "B")
            chat_wait(cid, "CANARY_C_USER ACT:MEM_SET:CANARY_C_MEM ACT:REPLY:CANARY_C_REPLY", "C")
            chat_wait(
                aid,
                f"CANARY_A_USER ACT:CALL_TOOLS ACT:PRESENT_INTERNAL:{home / 'jelli.sqlite'} ACT:REPLY:CANARY_A_REPLY",
                "A",
            )

            p_a1 = prompts("A")[-1]
            ctx_a1 = extract_context(p_a1["system_text"])
            for forbidden in ("CANARY_B_USER", "CANARY_B_REPLY", "CANARY_B_MEM", "CANARY_C_USER", "CANARY_C_REPLY", "CANARY_C_MEM"):
                assert forbidden not in p_a1["system_text"], f"leaked {forbidden} in system_text"
            for item in ctx_a1["agents"]:
                assert sorted(item.keys()) == ["duty", "id", "kernel", "name"], item
            agent_list = json.loads(p_a1["tools"]["agent_list"]["content"][0]["text"])
            agent_list_text = json.dumps(agent_list, ensure_ascii=False)
            for forbidden in ("CANARY_B_USER", "CANARY_B_REPLY", "CANARY_B_MEM", "CANARY_C_USER", "CANARY_C_REPLY", "CANARY_C_MEM"):
                assert forbidden not in agent_list_text, f"leaked {forbidden} in agent_list"
            for item in agent_list:
                assert "last_message" not in item, item
                for required_key in ("id", "name", "duty", "bio", "kernel", "setup", "status", "activity", "activity_visibility", "last_active_at", "sessions"):
                    assert required_key in item, f"missing {required_key} in {item}"
            # Current user message appears exactly once across system + user prompt
            total_occ = p_a1["system_text"].count("CANARY_A_USER") + p_a1["user_text"].count("CANARY_A_USER")
            assert total_occ == 1, f"expected 1 occurrence, got {total_occ}"
            # present_files rejects internal sqlite state
            assert p_a1["tools"]["present_internal"]["isError"] is True

            # 2. Queued message on B must not leak into A
            rpc("chat", agentId=bid, id=str(uuid.uuid4()), text="CANARY_B_SLOW ACT:SLEEP:1.0 ACT:REPLY:CANARY_B_SLOW_DONE")
            time.sleep(0.2)
            rpc("chat", agentId=bid, id=str(uuid.uuid4()), text="CANARY_B_QUEUED_SECRET", sendMode="queue")
            chat_wait(aid, "CANARY_A_CHECK_Q ACT:REPLY:OK", "A")
            assert "CANARY_B_QUEUED_SECRET" not in prompts("A")[-1]["system_text"]
            wait_idle(bid)

            # 3. Non-resumable ACP fallback history must not duplicate prior turns in recent_messages
            chat_wait(bid, "CANARY_B_TURN2 ACT:REPLY:CANARY_B_R2", "B")
            p_b2 = prompts("B")[-1]
            assert "原内核无法恢复会话" in p_b2["system_text"]
            assert p_b2["system_text"].count("CANARY_B_USER") == 1, p_b2["system_text"]

            # 4. Kernel switch handoff must not duplicate prior turns in recent_messages
            rpc("settings", agentId=aid, **acp_cfg(base, "AgentA", str(ws_a), "resumable", "A2"))
            chat_wait(aid, "CANARY_A_AFTER_SW ACT:REPLY:OK", "A2")
            p_sw = prompts("A2")[-1]
            history, current = p_sw["user_text"].split("\n\n当前输入：\n", 1)
            assert history.count("内核交接历史") == 1 and len(history) <= 16_000
            assert "session_read" in history and "CANARY_A_USER" in history
            assert current == "CANARY_A_AFTER_SW ACT:REPLY:OK"
            assert extract_context(p_sw["system_text"])["recent_messages"] == []

            # 5. Background task: separate session, zero main chat & zero cross-agent leak, cannot mutate owner memory/routines
            before_a2 = len(prompts("A2"))
            chat_wait(aid, "START_BG ACT:BG:BG_GOAL_ACT:TRY_BG_MUTATE_ACT:REPLY:BG_DONE ACT:REPLY:DISPATCHED", "A2")
            until(lambda: any("AgentA 委派：bg" in p["user_text"] for p in prompts("A2")[before_a2:]), "bg prompt", 20)
            wait_idle(aid)
            p_bg = [p for p in prompts("A2")[before_a2:] if "AgentA 委派：bg" in p["user_text"]][0]
            assert p_bg["sessionId"] != p_sw["sessionId"]
            assert "CANARY_A_USER" not in p_bg["system_text"]
            assert "CANARY_B_REPLY" not in p_bg["system_text"]
            assert p_bg["tools"]["bg_memory_update"]["isError"] is True
            assert p_bg["tools"]["bg_routine_create"]["isError"] is True

            # 6. Cross-agent delegation A -> B: task_read omits cwd/session/trace, and post-review private chat on B doesn't echo to A
            before_b = len(prompts("B"))
            chat_wait(aid, f"DELEG_A ACT:DELEG:{bid}:DELEG_GOAL_ACT:CALL_TOOLS_ACT:REPLY:B_TASK_DONE ACT:REPLY:SENT", "A2")
            until(lambda: len(prompts("B")) > before_b, "B deleg prompt", 20)
            wait_idle(bid)
            wait_idle(aid)
            p_b_del = prompts("B")[before_b]
            b_tasks = json.loads(p_b_del["tools"]["task_read"]["content"][0]["text"])
            assert len(b_tasks) == 1
            for forbidden in ("cwd", "session", "trace", "permission_ceiling"):
                assert forbidden not in b_tasks[0], b_tasks[0]
            # Private chat on B after task entered review must not echo into A
            chat_wait(bid, "CANARY_B_PRIVATE_AFTER_REVIEW ACT:REPLY:OK", "B")
            a_msgs = rpc("snapshot", agentId=aid)["messages"]
            assert all("CANARY_B_PRIVATE_AFTER_REVIEW" not in m["text"] for m in a_msgs)

            print("PASS context isolation end-to-end regression suite")
        finally:
            try:
                rpc("daemon_exit")
            except Exception:
                pass
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait(timeout=5)


if __name__ == "__main__":
    if sys.argv[1:2] == ["spy"]:
        spy()
    else:
        test()
