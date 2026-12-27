"""End-to-end test for PR 2: direct cross-agent messaging (queue, steer, auto-wake, delivery status)."""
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

            if "ACT:SLEEP:" in user_text:
                time.sleep(float(re.search(r"ACT:SLEEP:([0-9.]+)", user_text).group(1)))

            if "ACT:MSG_QUEUE:" in user_text:
                target, body = re.search(r"ACT:MSG_QUEUE:([^:]+):(\S+)", user_text).groups()
                tools["send"] = json.loads(
                    call_mcp("agent_message", {"target_id": target, "text": body, "mode": "queue"})[
                        "content"
                    ][0]["text"]
                )

            if "ACT:MSG_STEER:" in user_text:
                target, body = re.search(r"ACT:MSG_STEER:([^:]+):(\S+)", user_text).groups()
                tools["send"] = json.loads(
                    call_mcp("agent_message", {"target_id": target, "text": body, "mode": "steer"})[
                        "content"
                    ][0]["text"]
                )

            if "ACT:CHECK_MSG:" in user_text:
                target, mid = re.search(r"ACT:CHECK_MSG:([^:]+):(\S+)", user_text).groups()
                tools["status"] = json.loads(
                    call_mcp("agent_message_status", {"target_id": target, "message_id": mid})[
                        "content"
                    ][0]["text"]
                )

            m = re.search(r"ACT:REPLY:(\S+)", user_text)
            if "先别改数据库" in user_text:
                reply = "已收到即时补充_不改数据库"
            elif m:
                reply = m.group(1)
            elif "还差什么" in user_text:
                if "[独立私信回合]" in user_text:
                    tools["report"] = json.loads(
                        call_mcp("message_user", {"text": "我会继续补齐交付内容"})["content"][0]["text"]
                    )
                reply = "还差单测与文档"
            else:
                reply = "OK"

            record({"sessionId": session_id, "user_text": user_text, "tools": tools, "reply": reply})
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
    with tempfile.TemporaryDirectory(prefix="jelli-messaging-") as tmp:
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

            # Mushroom is configured but never started yet (no user chat)
            mush_id = rpc("agent_create", name="Mushroom")["id"]
            rpc("set_permission", agentId=mush_id, mode="full")
            rpc("settings", agentId=mush_id, **acp_cfg(base, log, "Mushroom", str(ws_mush), "MUSH"))

            # Scenario 4: 小星 sends direct message to unstarted Mushroom's main session (auto-wake, no task created)
            sent = chat_wait(star_id, "问Mushroom ACT:MSG_QUEUE:Mushroom:问问你还差什么 ACT:REPLY:SENT", "STAR")
            send_res = sent["tools"]["send"]
            assert send_res["target_agent_id"] == mush_id
            assert send_res["waking"] is True
            mid = send_res["message_id"]

            until(lambda: len(records("MUSH")) >= 1, "mushroom woken and replied", 20)
            wait_idle(mush_id)
            mush_rec = records("MUSH")[-1]
            assert "来自 Agent 小星" in mush_rec["user_text"]
            assert "问问你还差什么" in mush_rec["user_text"]
            assert mush_rec["reply"] == "还差单测与文档"
            # No background task was created for direct chat
            snapshot = rpc("snapshot", agentId=mush_id)
            assert snapshot["tasks"] == []
            report_id = mush_rec["tools"]["report"]["message_id"]
            assert any(m["id"] == report_id and m["text"] == "我会继续补齐交付内容"
                       for m in snapshot["messages"])

            for viewer in (star_id, mush_id):
                rows = rpc("snapshot", agentId=viewer, includeExchanges=True)["messages"]
                private = [(m["exchange_from"], m["exchange_to"], m["text"])
                           for m in rows if m.get("exchange_from")]
                assert private == [(star_id, mush_id, "问问你还差什么"),
                                   (mush_id, star_id, "还差单测与文档")], private
                assert any(m["id"] == report_id for m in rows) == (viewer == mush_id)

            # Check delivery status + reply via agent_message_status
            check = chat_wait(star_id, f"查投递 ACT:CHECK_MSG:Mushroom:{mid} ACT:REPLY:CHECKED", "STAR")
            st = check["tools"]["status"]
            assert st["delivery_stage"] == "delivered", st
            assert st["reply"]["text"] == "还差单测与文档", st

            # Scenario 5: Mushroom is busy running a turn; 小星 steers it mid-flight
            before_mush = len(records("MUSH"))
            rpc(
                "chat",
                agentId=mush_id,
                id=str(uuid.uuid4()),
                text="重构登录模块 ACT:SLEEP:1.5 ACT:REPLY:登录重构完成",
            )
            until(lambda: rpc("snapshot", agentId=mush_id)["main_status"] == "running", "mush running", 10)
            steer_turn = chat_wait(
                star_id,
                "补充要求 ACT:MSG_STEER:Mushroom:先别改数据库，其他继续 ACT:REPLY:STEERED",
                "STAR",
            )
            steer_res = steer_turn["tools"]["send"]
            assert steer_res["mode"] == "steer"
            assert steer_res["delivery_status"] == "guiding", steer_res

            # Wait for Mushroom to process the steering instruction
            until(
                lambda: any("先别改数据库" in r["user_text"] for r in records("MUSH")[before_mush:]),
                "mushroom received steer",
                25,
            )
            wait_idle(mush_id)
            steered = [r for r in records("MUSH")[before_mush:] if "先别改数据库" in r["user_text"]][-1]
            assert steered["reply"] == "已收到即时补充_不改数据库"

            print("PASS agent direct messaging & steer end-to-end test")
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
