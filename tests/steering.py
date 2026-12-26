"""Real daemon, deterministic peers. Run with python3 tests/steering.py."""
import json
import os
from unittest.mock import patch
from pathlib import Path
import sys
import time
import unittest

import recovery
from agent_workspace import connect_assistant, until
from local_setup import custom, running


def record(home, event):
    with (home / "received").open("a") as log:
        print(json.dumps(event), file=log)


def acp(home):
    for line in sys.stdin:
        v = json.loads(line)
        method = v.get("method")
        result = {}
        if method == "initialize":
            result = {"protocolVersion": 1, "agentCapabilities": {"loadSession": not (home / "unsafe").exists()}}
            if (home / "resume-only").exists():
                result["agentCapabilities"] = {"sessionCapabilities": {"resume": {}}}
        elif method in ("session/new", "session/load", "session/resume"):
            actual = "wrong" if (home / "mismatch").exists() else "fixture"
            result = {"sessionId": actual, "modes": {"currentModeId": "ask", "availableModes": [{"id": "ask", "name": "Ask"}]}}
            if (home / "models").exists():
                result["models"] = {"currentModelId": "base", "availableModels": [{"modelId": "base"}, {"modelId": "other"}]}
                runtime = bool(v["params"]["mcpServers"])
                if runtime or (home / "received").exists():
                    record(home, [method, v["params"].get("sessionId")])
        elif method == "session/set_model":
            if runtime:
                record(home, [method, v["params"]["modelId"]])
        elif method == "session/prompt":
            prompt = v["id"]
            message = v["params"]["prompt"][-1]["text"]
            record(home, [method, message])
            if message == "A":
                continue
            for part in ("三天", "室内"):
                recovery.send(method="session/update", params={"sessionId": "fixture", "update": {
                    "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": part}}})
            result = {"stopReason": "end_turn"}
        elif method == "session/cancel":
            record(home, [method])
            until((home / "release").exists, "cancel confirmation", 8)
            recovery.send(id=prompt, result={"stopReason": "cancelled"})
            continue
        recovery.send(id=v["id"], result=result)


def peer(home):
    mode = (home / "mode").read_text()
    def output(key):
        for delta in (key[:2], key[2:]):
            recovery.send(method="item/agentMessage/delta", params={"itemId": key, "delta": delta})
        for _ in range(2):
            recovery.send(method="item/completed", params={"item": {"type": "agentMessage", "id": key, "text": key}})
    for line in sys.stdin:
        v = json.loads(line)
        method = v.get("method", v.get("type"))
        if method == "initialize":
            recovery.send(id=v["id"], result={})
        elif method == "account/read":
            recovery.send(id=v["id"], result={"account": {"type": "apiKey"}})
        elif method == "config/read":
            record(home, [method])
            config = {} if (home / "no-config-model").exists() else {"model": "configured"}
            recovery.send(id=v["id"], result={"config": config})
        elif method == "model/list":
            if (home / "no-config-model").exists():
                more = v["params"].get("cursor") == "more"
                rows = [{"model": "catalog", "isDefault": True}] if more else [{"model": "reasoner"}]
                recovery.send(id=v["id"], result={"data": rows, "nextCursor": None if more else "more"})
                continue
            recovery.send(id=v["id"], result={"data": [{"model": "reasoner",
                "supportedReasoningEfforts": [{"reasoningEffort": "high"}]}]})
        elif method in ("thread/start", "thread/resume"):
            if mode == "models":
                record(home, [method, v["params"].get("threadId"), v["params"].get("model")])
            recovery.send(id=v["id"], result={"sandbox": {"type": "readOnly"},
                "approvalPolicy": "on-request", "model": v["params"].get("model"), "thread": {"id": "thread"}})
        elif method == "thread/unsubscribe":
            recovery.send(id=v["id"], result={"status": "unsubscribed"})
            recovery.send(method="thread/closed", params={"threadId": v["params"]["threadId"]})
        elif method == "turn/start":
            recovery.send(id=v["id"], result={"turn": {"id": "turn"}})
            if mode == "midstream":
                recovery.send(method="item/agentMessage/delta", params={"itemId": "early", "delta": "EAR"})
            if mode == "progress":
                output("FIRST")
            record(home, [method, v["params"]["input"][0]["text"]])
            if mode == "models":
                record(home, ["options", v["params"].get("model"), v["params"].get("effort")])
            if mode in ("queue", "models"):
                if v["params"]["input"][0]["text"] == "A":
                    until((home / "release").exists, "release first turn", 10)
                output("DONE")
                recovery.send(method="turn/completed", params={"turn": {"id": "turn", "status": "completed"}})
        elif method == "turn/steer":
            assert v["params"]["expectedTurnId"] == "turn" and v["params"]["threadId"] == "thread"
            message = v["params"]["input"][0]["text"]
            record(home, [method, message])
            if mode == "late":
                output("OLD")
                recovery.send(method="turn/completed", params={"turn": {"id": "turn", "status": "completed"}})
                continue
            if mode == "disconnect":
                until((home / "release").exists, "disconnect", 5)
                return
            if mode == "stall":
                continue
            recovery.send(id=v["id"], result={"turnId": "turn"})
            if message == "C":
                if mode == "midstream":
                    recovery.send(method="item/completed", params={"item": {"type": "agentMessage", "id": "early", "text": "EARLY"}})
                output("LAST")
                recovery.send(method="turn/completed", params={"turn": {"id": "turn", "status": "completed"}})
        elif method == "turn/interrupt":
            recovery.send(method="turn/completed", params={"turn": {"id": "turn", "status": "interrupted"}})
        elif method == "control_request":
            recovery.send(type="control_response", response={"request_id": "permission",
                "subtype": "success", "response": {"mode": "default"}})
        elif method == "user":
            for key in ("FIRST", "LAST"):
                recovery.send(type="stream_event", event={"delta": {"type": "text_delta", "text": key}})
                for _ in range(2):
                    recovery.send(type="assistant", message={"id": key, "content": [{"type": "text", "text": key}]})
            recovery.send(type="result", subtype="success", result="LAST")
        elif method == "get_state":
            recovery.send(type="response", id="state", success=True)
        elif method in ("prompt", "steer"):
            record(home, [method, v["message"]])
            recovery.send(type="response", command=method, id=v["id"], success=True, data={"disposition": "queued"})
            if method == "steer":
                recovery.send(type="message_end", message={"role": "user", "content": v["message"]})
            if method == "prompt":
                recovery.send(type="agent_start")
            if v["message"] == "C":
                for key in ("FIRST", "LAST"):
                    recovery.send(type="message_start", message={"role": "assistant"})
                    for delta in (key[:2], key[2:]):
                        recovery.send(type="message_update", assistantMessageEvent={"type": "text_delta", "delta": delta})
                    for _ in range(2):
                        recovery.send(type="message_end", message={"role": "assistant", "id": key, "content": key})
                recovery.send(type="agent_settled", aborted=False)


class Steering(unittest.TestCase):
    def setUp(self):
        p = recovery.ProtocolFaults()
        p.setUp()
        self.addCleanup(p.doCleanups)
        self.p = p
        self.home = p.home
        p.program.write_text(p.program.read_text().replace("recovery.py", "steering.py"))

    def start(self, mode, kernel="codex"):
        if kernel == "custom":
            ctx = running(self.home)
            self.rpc = ctx.__enter__()
            self.addCleanup(ctx.__exit__, None, None, None)
            cfg = custom(self.rpc("snapshot")["settings"])
            cfg["acp_args"] = [str(Path(__file__).resolve()), "acp", str(self.home)]
            connect_assistant(self.rpc, cfg, "Fixture")
        else:
            self.p.start(mode, kernel)
            self.rpc = self.p.rpc
        self.rpc("chat", id="A", text="A")
        until(lambda: self.log(), "prompt", 5)

    def log(self):
        path = self.home / "received"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def messages(self):
        return self.rpc("snapshot")["messages"]

    def send(self, quote=""):
        for key in ("B", "C", "B"):
            self.rpc("chat", id=key, text=key, replyTo=quote if key == "B" else "")

    def test_queue(self):
        self.start("queue")
        for key in ("B", "C", "B"):
            self.rpc("chat", id=key, text=key, sendMode="queue")
        self.assertEqual([m["status"] for m in self.messages()[1:]], ["queued", "queued"])
        (self.home / "release").touch()
        until(lambda: len(self.log()) == 3 and self.rpc("snapshot")["main_status"] == "idle", "queue drained", 10)
        self.assertEqual(self.log(), [["turn/start", key] for key in "ABC"])
        self.assertEqual([m["status"] for m in self.messages()], ["sent"] * 6)

    def test_legacy_acp_binding_with_explicit_model_can_still_send(self):
        (self.home / "models").touch()
        (self.home / "unsafe").touch()
        with running(self.home) as rpc:
            cfg = custom(rpc("snapshot")["settings"])
            cfg.update(acp_args=[str(Path(__file__).resolve()), "acp", str(self.home)], acp_model="other")
            connect_assistant(rpc, cfg, "Fixture")
            rpc("chat", id="first", text="first")
            until(lambda: rpc("snapshot")["main_status"] == "idle", "first reply", 8)
            view = rpc("snapshot")
        path = self.home / "agents" / view["main_agent_id"] / f"custom-{view['pi_session']}.json"
        data = json.loads(path.read_text())
        for key in ("acp_model", "default_model", "resumable"):
            del data[key]
        path.write_text(json.dumps(data))
        with running(self.home) as rpc:
            rpc("chat", id="second", text="second")
            until(lambda: rpc("snapshot")["main_status"] in ("idle", "error"), "second reply", 8)
            self.assertEqual(rpc("snapshot")["main_status"], "idle", rpc("snapshot")["error"])
            self.assertEqual(rpc("snapshot")["pi_session"], view["pi_session"])
            self.assertEqual(self.log()[-1], ["session/prompt", "second"])
            self.assertEqual(json.loads(path.read_text())["acp_model"], "other")
        path.write_text(json.dumps(data))
        (self.home / "unsafe").unlink()
        with running(self.home) as rpc:
            rpc("switch_engine", **dict(view["settings"], acp_model="base"))
            rpc("chat", id="third", text="third")
            until(lambda: rpc("snapshot")["main_status"] == "idle", "changed model", 8)
            self.assertEqual(rpc("snapshot")["pi_session"], view["pi_session"])
            self.assertIn(["session/load", "fixture"], self.log())
            self.assertEqual(json.loads(path.read_text())["acp_model"], "base")

    def test_acp_reconnect_checks_existing_session_without_a_prompt(self):
        (self.home / "models").touch()
        with running(self.home) as rpc:
            cfg = custom(rpc("snapshot")["settings"])
            cfg.update(acp_args=[str(Path(__file__).resolve()), "acp", str(self.home)])
            connect_assistant(rpc, cfg, "Fixture")
            rpc("chat", id="first", text="first")
            until(lambda: rpc("snapshot")["main_status"] == "idle", "first reply", 8)
            (self.home / "mismatch").touch()
            rpc("chat", id="second", text="second")
            until(lambda: rpc("snapshot")["main_status"] == "error", "mismatch", 8)
            before = rpc("snapshot")
            args = dict(session=before["pi_session"], fresh=False)
            count = len(self.log())
            with self.assertRaisesRegex(ValueError, "恢复的会话不匹配"):
                rpc("recover_session", **args)
            (self.home / "mismatch").unlink()
            (self.home / "unsafe").touch()
            with self.assertRaisesRegex(ValueError, "不支持恢复"):
                rpc("recover_session", **args)
            self.assertEqual(rpc("snapshot")["main_status"], "error")
            (self.home / "resume-only").touch()
            rpc("recover_session", **args)
            self.assertEqual(self.log()[count:], [["session/load", "fixture"], ["session/resume", "fixture"]])
            self.assertEqual(rpc("snapshot")["main_status"], "idle")
            self.assertEqual(rpc("snapshot")["messages"], before["messages"])

    def test_acp_switch_and_restore_default(self):
        (self.home / "models").touch()
        cfg = None
        for index, (method, model) in enumerate([("connect_agent", ""), ("switch_engine", "other"), ("settings", "")]):
            with running(self.home) as rpc:
                if index == 0:
                    cfg = custom(rpc("snapshot")["settings"])
                    cfg["acp_args"] = [str(Path(__file__).resolve()), "acp", str(self.home)]
                    connect_assistant(rpc, cfg, "Fixture")
                    cfg = rpc("snapshot")["settings"]
                    session = rpc("snapshot")["pi_session"]
                else:
                    rpc(method, **dict(cfg, acp_model=model))
                self.assertEqual(rpc("snapshot")["pi_session"], session)
                rpc("chat", id=str(index), text=str(index))
                until(lambda: rpc("snapshot")["main_status"] == "idle", "ACP model change", 8)
        self.assertEqual(self.log(), [
            ["session/new", None], ["session/prompt", "0"],
            ["session/load", "fixture"], ["session/set_model", "other"], ["session/prompt", "1"],
            ["session/load", "fixture"], ["session/set_model", "base"], ["session/prompt", "2"]])
        (self.home / "unsafe").touch()
        with running(self.home) as rpc:
            rpc("switch_engine", **dict(cfg, acp_model="other"))
            rpc("chat", id="fail", text="do not fork")
            until(lambda: rpc("snapshot")["main_status"] == "error", "refuse new session", 8)
            self.assertEqual(rpc("snapshot")["pi_session"], session)
            self.assertEqual(len(self.log()), 8)

    def test_switch_model_and_effort_in_place(self):
        self.start("models")
        until(lambda: len(self.log()) == 3, "first turn", 5)
        before = self.rpc("snapshot")
        self.rpc("chat", id="B", text="B", sendMode="queue")
        model = dict(before["settings"], codex_model="reasoner")
        self.rpc("switch_engine", **model)
        self.rpc("chat", id="C", text="C", sendMode="queue")
        self.rpc("settings", **dict(model, thinking_effort="high"))
        self.assertEqual(self.rpc("snapshot")["pi_session"], before["pi_session"])
        self.rpc("chat", id="D", text="D", sendMode="queue")
        (self.home / "release").touch()
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "queue drained", 12)
        expected = []
        for key, model, effort in [("A", None, None), ("B", None, None),
                                   ("C", "reasoner", None), ("D", "reasoner", "high")]:
            expected.append(["thread/start", None, None] if key == "A" else ["thread/resume", "thread", model])
            expected.extend([["turn/start", key], ["options", model, effort]])
        self.assertEqual(self.log(), expected)

    def test_codex_restore_defaults_on_the_existing_thread(self):
        (self.home / "release").touch()
        self.start("models")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "first reply", 8)
        before = self.rpc("snapshot")
        cfg = before["settings"]
        def ask(key, model="", effort=""):
            self.rpc("settings", **dict(cfg, codex_model=model, thinking_effort=effort))
            self.rpc("chat", id=key, text=key)
            until(lambda: self.rpc("snapshot")["main_status"] == "idle", key, 8)

        ask("B", "reasoner", "high")
        ask("C")
        ask("D")
        ask("E", effort="high")
        (self.home / "no-config-model").touch()
        ask("F")
        self.assertEqual(self.rpc("snapshot")["pi_session"], before["pi_session"])
        self.assertEqual([row for row in self.log() if row[0] != "turn/start"], [
            ["thread/start", None, None], ["options", None, None],
            ["thread/resume", "thread", "reasoner"], ["options", "reasoner", "high"],
            ["config/read"], ["thread/resume", "thread", "configured"], ["options", "configured", None],
            ["thread/resume", "thread", None], ["options", None, None],
            ["thread/resume", "thread", None], ["options", None, "high"],
            ["config/read"], ["thread/resume", "thread", "catalog"], ["options", "catalog", None],
        ])

    def test_direct(self):
        self.start("direct")
        self.send()
        until(lambda: self.messages()[-1]["text"] == "LAST", "answer", 5)
        self.assertEqual(self.log(), [["turn/start", "A"], ["turn/steer", "B"], ["turn/steer", "C"]])
        self.assertEqual([m["text"] for m in self.messages()], ["A", "B", "C", "LAST"])

    def test_quote(self):
        self.start("progress")
        until(lambda: len(self.messages()) == 2, "progress", 5)
        self.send("reply:A")
        until(lambda: self.messages()[-1]["text"] == "LAST", "answer", 5)
        self.assertEqual(self.log()[1][1], "引用消息 [reply:A]：\nFIRST\n\nB")
        self.assertEqual([m["text"] for m in self.messages()], ["A", "FIRST", "B", "C", "LAST"])

    def test_claude(self):
        with patch.dict(os.environ, JELLI_CLAUDE=str(self.p.program)):
            self.p.start("claude")
        self.rpc = self.p.rpc
        self.rpc("settings", **dict(self.rpc("snapshot")["settings"], kernel="claude"))
        self.rpc("chat", id="A", text="A")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "settled", 5)
        self.assertEqual([m["text"] for m in self.messages()], ["A", "FIRST", "LAST"])

    def test_pi(self):
        self.start("pi", "pi")
        self.send()
        until(lambda: self.messages()[-1]["text"] == "LAST", "answer", 5)
        self.assertEqual([m["status"] for m in self.messages()[1:3]], ["guided", "guided"])
        self.assertEqual(self.log(), [["prompt", "A"], ["steer", "B"], ["steer", "C"]])
        self.assertEqual([m["text"] for m in self.messages()], ["A", "B", "C", "FIRST", "LAST"])

    def test_completion_race(self):
        self.start("late")
        self.rpc("chat", id="B", text="B")
        until(lambda: self.messages()[-1]["status"] == "outdated", "old result labelled", 5)
        until(lambda: self.messages()[1]["status"] == "unconfirmed", "unconfirmed", 5)
        self.assertEqual(len(self.log()), 2)

    def test_disconnect(self):
        self.start("disconnect")
        self.send()
        until(lambda: len(self.log()) == 2, "steer", 5)
        (self.home / "release").touch()
        until(lambda: self.messages()[-1]["status"] == "paused", "paused", 5)
        self.assertEqual([m["status"] for m in self.messages()], ["interrupted", "unconfirmed", "paused"])
        self.rpc("resume_guidance", id="C")
        until(lambda: self.rpc("snapshot")["main_status"] == "waiting", "directory review", 5)
        self.assertEqual(len(self.log()), 2)
        self.rpc("resolve_directory", input_id="A")
        until(lambda: len(self.log()) == 3, "resume", 5)
        self.assertTrue(self.log()[-1][1].endswith("C"))

    def test_restart_during_steer(self):
        self.start("stall")
        self.send()
        until(lambda: len(self.log()) == 2, "first steering request", 5)
        self.p.stop()
        self.p.start("stall")
        self.rpc = self.p.rpc
        self.send()
        self.assertEqual([m["status"] for m in self.messages()], ["interrupted", "unconfirmed", "paused"])
        self.assertEqual(len(self.log()), 2)

    def test_midstream(self):
        self.start("midstream")
        self.send()
        until(lambda: self.messages()[-1]["text"] == "LAST", "updated answer", 5)
        self.assertEqual([m["text"] for m in self.messages()], ["A", "B", "C", "EARLY", "LAST"])
        self.assertEqual([m["status"] for m in self.messages()[-2:]], ["outdated", "sent"])
        self.assertEqual([v[1] for v in self.log()], ["A", "B", "C"])
        self.assertEqual(len(self.rpc("local_usage")), 1)

    def test_lost_resume_capability(self):
        self.start("safe", "custom")
        self.send()
        until(lambda: len(self.log()) == 2, "cancel", 5)
        (self.home / "unsafe").touch()
        (self.home / "release").touch()
        until(lambda: self.messages()[1]["status"] == "paused", "not delivered", 5)
        self.assertEqual(len(self.log()), 2)
        self.assertFalse(self.rpc("sessions")[0]["busy"])
        self.rpc("resume_guidance", id="B")
        until(lambda: len(self.log()) == 3, "manual continuation", 5)
        self.assertTrue(self.log()[-1][1].endswith("B\nC"))

    def test_stop_during_cancel(self):
        self.start("safe", "custom")
        self.send()
        until(lambda: len(self.log()) == 2, "cancel", 5)
        self.rpc("main_stop")
        (self.home / "release").touch()
        until(lambda: self.messages()[1]["status"] == "paused", "paused", 5)
        self.assertEqual(len(self.log()), 2)
        self.assertEqual(self.messages()[2]["status"], "saved")

    def test_confirmed_cancel(self):
        self.start("safe", "custom")
        self.send()
        until(lambda: len(self.log()) == 2, "cancel", 5)
        self.assertEqual(self.log()[1], ["session/cancel"])
        (self.home / "release").touch()
        until(lambda: len(self.log()) == 3, "continuation", 5)
        self.assertTrue(self.log()[2][1].endswith("B\nC"))
        until(lambda: self.messages()[-1]["text"] == "三天室内", "combined reply", 5)

    def test_resume_stopped_turn(self):
        (self.home / "unsafe").touch()
        self.start("unsafe", "custom")
        self.rpc("main_stop")
        (self.home / "release").touch()
        until(lambda: self.messages()[0]["status"] == "cancelled", "stopped", 5)
        self.rpc("resume_guidance", id="A")
        self.rpc("resume_guidance", id="A")
        until(lambda: self.messages()[-1]["text"] == "三天室内", "continued", 5)
        self.assertEqual(len(self.log()), 3)
        self.assertEqual(self.log()[:2], [["session/prompt", "A"], ["session/cancel"]])
        self.assertTrue(self.log()[2][1].startswith("引用消息 [A]："))
        self.assertIn("避免重复已完成的操作", self.log()[2][1])
        self.assertEqual(self.messages()[0]["status"], "cancelled")
        self.assertEqual(self.messages()[0]["status_detail"], "执行已停止，已继续")

    def test_resume_stopped_turn_with_saved_guidance(self):
        (self.home / "unsafe").touch()
        self.start("unsafe", "custom")
        self.send()
        self.rpc("main_stop")
        (self.home / "release").touch()
        until(lambda: self.messages()[1]["status"] == "paused", "paused", 5)
        self.rpc("resume_guidance", id="A")
        self.rpc("resume_guidance", id="A")
        until(lambda: self.messages()[-1]["text"] == "三天室内", "continued", 5)
        self.assertEqual(len(self.log()), 3)
        self.assertTrue(self.log()[2][1].endswith("B\nC"))

    def test_unsafe_stop(self):
        (self.home / "unsafe").touch()
        self.start("unsafe", "custom")
        self.send()
        time.sleep(.3)
        self.assertEqual(len(self.log()), 1)
        self.rpc("main_stop")
        (self.home / "release").touch()
        until(lambda: self.messages()[1]["status"] == "paused", "paused", 5)
        self.assertEqual(self.messages()[2]["status"], "saved")
        self.rpc("resume_guidance", id="B")
        until(lambda: len(self.log()) == 3, "manual", 5)
        self.assertTrue(self.log()[2][1].endswith("B\nC"))


if __name__ == "fixture":
    peer(Path.cwd().parent)
elif __name__ == "__main__":
    if sys.argv[1:2] == ["acp"]:
        acp(Path(sys.argv[2]))
    else:
        unittest.main()
