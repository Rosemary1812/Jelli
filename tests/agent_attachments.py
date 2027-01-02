"""End-to-end test for PR 3: cross-session attachment listing, visual MCP image reading, and original image forwarding."""
import json
import os
from pathlib import Path
import re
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

            if "ACT:FIND_AND_FORWARD:" in user_text:
                src, dst = re.search(r"ACT:FIND_AND_FORWARD:([^:]+):(\S+)", user_text).groups()
                listed = call_mcp("attachment_list", {"agent_id": src, "kind": "image"})
                listed_json = json.loads(listed["content"][0]["text"])
                att_id = listed_json["attachments"][0]["id"]
                read_raw = call_mcp("attachment_read", {"attachment_id": att_id})
                profile = call_mcp("agent_update_profile", {"agent_id": dst, "avatar_attachment_id": att_id})
                tools["avatar"] = json.loads(profile["content"][0]["text"])["avatar_id"]
                fwd = call_mcp(
                    "agent_message",
                    {"target_id": dst, "attachments": [att_id]},
                )
                tools["listed"] = listed_json
                tools["read_content_types"] = [c["type"] for c in read_raw["content"]]
                tools["read_meta"] = json.loads(read_raw["content"][0]["text"])
                tools["read_image_mime"] = read_raw["content"][1]["mimeType"]
                tools["read_image_has_data"] = bool(read_raw["content"][1]["data"])
                tools["forward"] = json.loads(fwd["content"][0]["text"])

            m = re.search(r"ACT:REPLY:(\S+)", user_text)
            reply = m.group(1) if m else "RECEIVED"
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
    with tempfile.TemporaryDirectory(prefix="jelli-attachments-") as tmp:
        fixtures = Path(tmp)
        home = fixtures / "data"
        log = fixtures / "spy.jsonl"
        log.touch()
        ws_star, ws_mush, ws_rev = (fixtures / "ws-star", fixtures / "ws-mush", fixtures / "ws-rev")
        for d in (ws_star, ws_mush, ws_rev):
            d.mkdir()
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

            rev_id = rpc("agent_create", name="Reviewer")["id"]
            rpc("set_permission", agentId=rev_id, mode="full")
            rpc("settings", agentId=rev_id, **acp_cfg(base, log, "Reviewer", str(ws_rev), "REV"))

            # User uploads a screenshot into home/attachments and sends it to Mushroom
            att_dir = home / "attachments"
            att_dir.mkdir(parents=True, exist_ok=True)
            img = att_dir / "0-error-screenshot.png"
            img.write_bytes((ROOT / "app/gallery-fixtures/portrait.png").read_bytes())
            chat_wait(
                mush_id,
                f"请看这张报错截图\n请让执行助手读取这些附件：\n- `{img}`\nACT:REPLY:看到了截图",
                "MUSH",
            )

            # Scenario 3: 小星 locates Mushroom's screenshot, reads it visually (MCP image content), and forwards original image to Reviewer
            star_rec = chat_wait(
                star_id,
                "把Mushroom那张截图发给Reviewer看看 ACT:FIND_AND_FORWARD:Mushroom:Reviewer ACT:REPLY:已转发",
                "STAR",
            )
            assert star_rec["tools"]["listed"]["total"] == 1
            assert star_rec["tools"]["read_content_types"] == ["text", "image"]
            assert star_rec["tools"]["read_image_mime"] == "image/png"
            assert star_rec["tools"]["read_image_has_data"] is True
            assert "_mcp_image" not in star_rec["tools"]["read_meta"]
            assert star_rec["tools"]["forward"]["forwarded_attachments"] == 1

            until(lambda: len(records("REV")) >= 1, "reviewer received forwarded image", 20)
            wait_idle(rev_id)
            rev_rec = records("REV")[-1]
            assert str(img) in rev_rec["user_text"]
            assert "error-screenshot.png" in rev_rec["user_text"]

            # Verify Reviewer's chat history preserves the actual file attachment Presentation
            rev_snap = rpc("snapshot", agentId=rev_id)
            avatar = next(a["avatar_id"] for a in rev_snap["agents"] if a["id"] == rev_id)
            assert avatar and avatar == star_rec["tools"]["avatar"]
            assert (home / "avatars" / (avatar + ".png")).is_file()
            fwd_msg = [m for m in rev_snap["messages"] if m["role"] == "agent"][-1]
            assert len(fwd_msg["content"]) == 1
            assert fwd_msg["content"][0]["kind"] == "files"

            print("PASS cross-session attachment reading & original image forwarding end-to-end test")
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
