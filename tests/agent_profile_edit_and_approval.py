"""End-to-end test for PR 5: message_edit, agent_update_profile, and superior question/approval handling."""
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
            reply = f"{tag} 第一版回复"
            out = {}
            if any(l == "RUN_PR5_EDIT_AND_PROFILE" for l in lines):
                edited = json.loads(call_mcp("message_edit", {
                    "text": "小星 第二版修正回复",
                    "reason": "补充遗漏细节",
                })["content"][0]["text"])
                prof = json.loads(call_mcp("agent_update_profile", {
                    "agent_id": "Mushroom",
                    "name": "墨鱼",
                    "duty": "负责数据库与后端接口审查",
                    "bio": "专注高可用架构",
                })["content"][0]["text"])
                out = {"edited": edited, "prof": prof}
                reply = "PR5_EDIT_PROFILE_DONE"
            elif any(l.strip() == "RUN_PR5_TASK_ASK" for l in lines) and tag == "MUSH":
                q = json.loads(call_mcp("task_ask", {
                    "question": "缓存策略选择哪个？",
                    "options": ["LRU", "LFU"],
                })["content"][0]["text"])
                sens = json.loads(call_mcp("task_ask", {
                    "question": "确认删除旧生产表？",
                    "sensitive": True,
                })["content"][0]["text"])
                out = {"q": q, "sens": sens}
                reply = "ASKED"
            elif any(l.startswith("RUN_PR5_ANSWER|") for l in lines):
                line_cmd = next(l for l in lines if l.startswith("RUN_PR5_ANSWER|"))
                parts = line_cmd.split("RUN_PR5_ANSWER|", 1)[1].split("|")
                qid, sid = parts[0].strip(), parts[1].strip()
                ans_q_raw = call_mcp("approval_answer", {
                    "id": qid,
                    "answer": "LRU",
                })
                ans_s = call_mcp("approval_answer", {
                    "id": sid,
                    "answer": "确认",
                })
                out = {
                    "ans_q_raw": ans_q_raw,
                    "ans_q": json.loads(ans_q_raw["content"][0]["text"]) if not ans_q_raw.get("isError") else None,
                    "ans_s_err": ans_s.get("isError", False),
                    "ans_s_text": ans_s["content"][0]["text"],
                }
                reply = "ANSWERED"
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
    with tempfile.TemporaryDirectory(prefix="jelli-pr5-") as tmp:
        fixtures = Path(tmp)
        home = fixtures / "data"
        log = fixtures / "spy.jsonl"
        log.touch()
        ws = fixtures / "ws"
        ws_mush = fixtures / "ws-mush"
        ws.mkdir()
        ws_mush.mkdir()
        env = {**os.environ, "JELLI_HOME": str(home), "JELLI_EXTENSION": str(ROOT / "extensions/coordinator.mjs")}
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

            def records(tag):
                return [
                    e
                    for line in log.read_text(encoding="utf-8").splitlines()
                    if line.strip() and (e := json.loads(line))["tag"] == tag
                ]

            def chat_wait(aid, text, tag):
                before = len(records(tag))
                rpc("chat", agentId=aid, id=str(uuid.uuid4()), text=text)
                # A background task report may reach the same agent before this turn.
                def matching_turn():
                    return next((e for e in records(tag)[before:]
                                 if text in e["text"].splitlines()), None)
                return until(matching_turn, f"reply {tag}", 20)

            base = rpc("snapshot")["settings"]
            connect_assistant(rpc, acp_cfg(base, log, "小星", str(ws), "STAR"), "小星")
            star_id = rpc("snapshot")["main_agent_id"]
            rpc("set_permission", agentId=star_id, mode="full")

            mush_id = rpc("agent_create", name="Mushroom")["id"]
            rpc("set_permission", agentId=mush_id, mode="full")
            rpc("settings", agentId=mush_id, **acp_cfg(base, log, "Mushroom", str(ws_mush), "MUSH"))

            # First turn so Star has a completed assistant reply to edit
            chat_wait(star_id, "你好", "STAR")
            until(lambda: any(m["role"] == "assistant" and m["status"] == "sent" for m in rpc("snapshot", agentId=star_id)["messages"]), "first reply", 15)

            # 1. message_edit + agent_update_profile via MCP
            res1 = chat_wait(star_id, "RUN_PR5_EDIT_AND_PROFILE", "STAR")["out"]
            assert res1["edited"]["edited"] is True
            assert res1["edited"]["revision_count"] == 1
            assert res1["prof"]["name"] == "墨鱼"
            assert res1["prof"]["duty"] == "负责数据库与后端接口审查"
            assert res1["prof"]["bio"] == "专注高可用架构"
            read_star = rpc("session_read", agent_id=star_id)
            assert any(m["text"] == "小星 第二版修正回复" and m["edited"] is True and m["edit_history_count"] == 1 for m in read_star["messages"])

            # 2. Delegate task to renamed Agent "墨鱼", child calls task_ask (normal + sensitive)
            rpc("task_start", agentId=star_id, target_id="墨鱼", title="缓存选型", goal="RUN_PR5_TASK_ASK")
            until(lambda: any(e.get("out", {}).get("q") for e in records("MUSH")), "child task_ask", 20)
            mush_out = next(e["out"] for e in records("MUSH") if e.get("out", {}).get("q"))
            qid = mush_out["q"]["approval_id"]
            sid = mush_out["sens"]["approval_id"]

            # Verify task_question surfaces as a normal chat message (NOT an approval card in snapshot.approvals)
            mush_snap = rpc("snapshot", agentId=mush_id)
            assert not any(a["method"] == "task_question" for a in mush_snap["approvals"]), (
                f"task_question must not render as an approval card: {mush_snap['approvals']}"
            )
            assert any("【任务提问" in m["text"] and "LRU" in m["text"] for m in mush_snap["messages"]), (
                f"task_question should appear as direct chat message: {mush_snap['messages']}"
            )

            # 3. Superior Agent answers normal question, but is REJECTED on sensitive confirmation
            res2 = chat_wait(star_id, f"RUN_PR5_ANSWER|{qid}|{sid}|", "STAR")["out"]
            assert res2["ans_q"]["status"] == "answered"
            assert res2["ans_q"]["matched_option"] is True
            assert res2["ans_s_err"] is True and "敏感操作" in res2["ans_s_text"]
            until(lambda: any("来源：上级代答" in e["text"] and "LRU" in e["text"] for e in records("MUSH")), "child received superior answer", 15)

            # 4. User quotes the sensitive question message in normal chat to confirm
            rpc("chat", agentId=mush_id, id=str(uuid.uuid4()), text="确认清空旧缓存", replyTo=f"question:{sid}")
            until(lambda: any("来源：用户答复" in e["text"] and "确认清空旧缓存" in e["text"] for e in records("MUSH")), "child received direct user chat answer", 15)

            print("PASS PR 5 message_edit, agent_update_profile, and superior approval_answer end-to-end test")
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
