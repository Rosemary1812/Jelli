"""End-to-end test for PR 1: cross-agent awareness, real-time tool activity, and session_read pagination."""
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
            user_text = prompts[-1] if prompts else ""
            tools = {}

            if "ACT:TOOL_EDIT:" in user_text:
                target = re.search(r"ACT:TOOL_EDIT:(\S+)", user_text).group(1)
                send(
                    method="session/update",
                    params={
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": "tc-1",
                            "kind": "edit",
                            "title": target,
                        },
                    },
                )

            if "ACT:SLEEP:" in user_text:
                time.sleep(float(re.search(r"ACT:SLEEP:([0-9.]+)", user_text).group(1)))

            if "ACT:INSPECT_LIVE:" in user_text:
                target = re.search(r"ACT:INSPECT_LIVE:(\S+)", user_text).group(1)
                tools["agent_list"] = json.loads(call_mcp("agent_list")["content"][0]["text"])
                tools["session_list"] = json.loads(
                    call_mcp("session_list", {"agent_id": target})["content"][0]["text"]
                )
                tools["last_reply"] = json.loads(
                    call_mcp("session_read", {"agent_id": target, "only_last_reply": True})["content"][0]["text"]
                )

            if "ACT:READ_HISTORY:" in user_text:
                target = re.search(r"ACT:READ_HISTORY:(\S+)", user_text).group(1)
                p1 = json.loads(call_mcp("session_read", {"agent_id": target, "limit": 2})["content"][0]["text"])
                p2 = json.loads(
                    call_mcp(
                        "session_read",
                        {"agent_id": target, "limit": 2, "before": p1["pagination"]["oldest_id"]},
                    )["content"][0]["text"]
                )
                q = json.loads(call_mcp("session_read", {"agent_id": target, "query": "JWT"})["content"][0]["text"])
                around = json.loads(
                    call_mcp(
                        "session_read",
                        {"agent_id": target, "around": q["messages"][0]["id"], "limit": 3},
                    )["content"][0]["text"]
                )
                tools["page1"] = p1
                tools["page2"] = p2
                tools["query"] = q
                tools["around"] = around

            m = re.search(r"ACT:REPLY:(\S+)", user_text)
            reply = m.group(1) if m else "OK"
            record({"sessionId": session_id, "tools": tools, "reply": reply})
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
        "acp_args": [str(Path(__file__).resolve()), "spy", str(log), tag],
        "acp_model": "test",
    }


def test():
    with tempfile.TemporaryDirectory(prefix="jelli-awareness-") as tmp:
        fixtures = Path(tmp)
        home = fixtures / "data"
        log = fixtures / "spy.jsonl"
        log.touch()
        ws_star = fixtures / "ws-star"
        ws_mush = fixtures / "ws-mush"
        for d in (ws_star, ws_mush):
            d.mkdir()
        env = {**os.environ, "JELLI_HOME": str(home), "JELLI_EXTENSION": str(ROOT / "extensions/coordinator.mjs")}
        proc = subprocess.Popen(
            [DAEMON],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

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
                return until(
                    lambda: (
                        s
                        if (s := rpc("snapshot", agentId=aid))["main_status"] == "idle"
                        and not any(q["status"] in ("queued", "sending") for q in s.get("queue", []))
                        else None
                    ),
                    f"idle {aid}",
                    timeout,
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
                wait_idle(aid)
                return records(tag)[-1]

            base = rpc("snapshot")["settings"]
            connect_assistant(rpc, acp_cfg(base, log, "小星", str(ws_star), "STAR"), "小星")
            star_id = rpc("snapshot")["main_agent_id"]
            rpc("set_permission", agentId=star_id, mode="full")

            mush_id = rpc("agent_create", name="Mushroom")["id"]
            rpc("set_permission", agentId=mush_id, mode="full")
            rpc("settings", agentId=mush_id, **acp_cfg(base, log, "Mushroom", str(ws_mush), "MUSH"))

            # Populate Mushroom's PROFILE.md with duty and bio
            mush_dir = home / "agents" / mush_id
            mush_dir.mkdir(parents=True, exist_ok=True)
            (mush_dir / "PROFILE.md").write_text(
                "# Agent 身份\n\n<!-- jelli-name:start -->\nMushroom\n<!-- jelli-name:end -->\n\n## 职责\n负责后端认证与数据库\n\n## 简介\nRust 后端开发主力\n",
                encoding="utf-8",
            )

            # Seed Mushroom's history
            chat_wait(mush_id, "讨论认证方案 ACT:REPLY:认证方案采用_JWT_令牌", "MUSH")
            chat_wait(mush_id, "确认数据库迁移 ACT:REPLY:迁移脚本已就绪", "MUSH")

            # Scenario 1: Mushroom is actively editing auth.rs while 小星 inspects it in real time
            rpc(
                "chat",
                agentId=mush_id,
                id=str(uuid.uuid4()),
                text="实现认证 ACT:TOOL_EDIT:auth.rs ACT:SLEEP:1.8 ACT:REPLY:认证模块已完成",
            )
            until(
                lambda: (
                    s
                    if "正在修改代码（auth.rs）" in (s := rpc("snapshot", agentId=mush_id)).get("activity", "")
                    else None
                ),
                "mushroom activity visible",
                10,
            )

            live = chat_wait(star_id, "看看Mushroom在干什么 ACT:INSPECT_LIVE:Mushroom ACT:REPLY:OK", "STAR")
            mush_card = [a for a in live["tools"]["agent_list"] if a["id"] == mush_id][0]
            assert mush_card["duty"] == "负责后端认证与数据库", mush_card
            assert mush_card["bio"] == "Rust 后端开发主力", mush_card
            assert mush_card["status"] == "running", mush_card
            assert mush_card["activity"] == "正在修改代码（auth.rs）", mush_card
            assert mush_card["activity_visibility"] == "tool_level", mush_card
            assert mush_card["last_active_at"], mush_card

            sess = live["tools"]["session_list"]["sessions"][0]
            assert sess["agent_id"] == mush_id
            assert sess["status"] == "running"
            assert sess["activity"] == "正在修改代码（auth.rs）"

            last_r = live["tools"]["last_reply"]
            assert last_r["last_completed_reply"]["text"] == "迁移脚本已就绪", last_r
            wait_idle(mush_id)

            # Record Mushroom's last_active_at after it finishes, then ensure session_read does not change it
            after_work_active = rpc("agent_list")
            del after_work_active  # user-side RPC
            # Read history via 小星
            hist = chat_wait(star_id, "查Mushroom历史 ACT:READ_HISTORY:Mushroom ACT:REPLY:DONE", "STAR")
            p1 = hist["tools"]["page1"]
            p2 = hist["tools"]["page2"]
            q = hist["tools"]["query"]
            around = hist["tools"]["around"]

            assert len(p1["messages"]) == 2
            assert p1["pagination"]["has_more_before"] is True
            assert len(p2["messages"]) == 2
            # No overlapping IDs between page 1 and page 2
            ids1 = {m["id"] for m in p1["messages"]}
            ids2 = {m["id"] for m in p2["messages"]}
            assert ids1.isdisjoint(ids2), (ids1, ids2)
            assert p1["last_completed_reply"]["text"] == "认证模块已完成"
            assert len(q["messages"]) == 2
            assert any(m["role"] == "assistant" and "JWT" in m["text"] for m in q["messages"])
            assert len(around["messages"]) == 3
            assert any("JWT" in m["text"] for m in around["messages"])

            # Verify last_active_at was NOT modified by 小星's reads
            live2 = chat_wait(star_id, "再查一次 ACT:INSPECT_LIVE:Mushroom ACT:REPLY:OK2", "STAR")
            assert live2["tools"]["last_reply"]["last_active_at"] == p1["last_active_at"]

            print("PASS agent awareness & session_read end-to-end test")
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
