#!/usr/bin/env python3
"""Exercise the real daemon with deterministic protocol faults, without model calls."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import sys
import time
import unittest
import urllib.request

from agent_workspace import connect_assistant, until
from local_setup import running

ROOT = Path(__file__).resolve().parent.parent
BINARY = ROOT / 'target/debug/jelli-daemon'
LOCAL_RPC = urllib.request.build_opener(urllib.request.ProxyHandler({}))

FAKE_PI = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
home=pathlib.Path(os.environ['JELLI_HOME'])
p=home/'pi-launches'; n=int(p.read_text())+1 if p.exists() else 1; p.write_text(str(n))
mode=(home/'pi-mode').read_text()
def emit(v): print(json.dumps(v),flush=True)
for line in sys.stdin:
 v=json.loads(line)
 with (home/'pi-input.jsonl').open('a') as f: f.write(json.dumps({'launch':n,**v})+'\n')
 if n==1 and mode=='connect-stall': continue
 if v.get('type')=='get_state': emit({'id':'state','type':'response','success':True,'data':{}})
 elif v.get('type')=='prompt':
  if n==1 and mode=='turn-stall':
   emit({'type':'response','command':'prompt','success':True})
   emit({'type':'message_start','message':{'role':'assistant'}})
   emit({'type':'message_update','assistantMessageEvent':{'type':'text_delta','delta':'partial'}})
   continue
  emit({'id':v.get('id'),'type':'response','command':'prompt','success':True,'data':{'disposition':'handled'}})
 elif v.get('type')=='abort' and not (n==1 and mode=='turn-stall'):
  emit({'type':'response','command':'abort','success':True})
  emit({'type':'agent_settled','aborted':True})
'''

class Recovery(unittest.TestCase):
 def setUp(self):
  (ROOT/'.local').mkdir(exist_ok=True)
  self.home=Path(tempfile.mkdtemp(prefix='recovery-',dir=ROOT/'.local'))
  self.process=None
  self.log=(self.home/'daemon.log').open('a')
  path=self.home/'fake-pi';path.write_text(FAKE_PI);path.chmod(0o700)
  (self.home/'pi-mode').write_text('normal')
  self.env=dict(os.environ,JELLI_HOME=str(self.home),JELLI_PI=str(self.home/'fake-pi'),JELLI_CODEX=str(self.home/'fake-codex'))
  print('Evidence:',self.home,flush=True)
 def start(self):
  (self.home/'endpoint.json').unlink(missing_ok=True)
  self.process=subprocess.Popen([str(BINARY)],env=self.env,stdout=self.log,stderr=self.log)
  self.wait(lambda: (self.home/'endpoint.json').exists())
 def stop(self):
  if self.process:
   self.process.terminate();self.process.wait(timeout=5);self.process=None
 def tearDown(self): self.stop();self.log.close()
 def rpc(self,method,args=None):
  ep=json.loads((self.home/'endpoint.json').read_text())
  req=urllib.request.Request('http://'+ep['address']+'/rpc',data=json.dumps({'method':method,'args':args or {}}).encode(),headers={'Authorization':'Bearer '+ep['token']})
  with LOCAL_RPC.open(req,timeout=3) as response:
   body=json.load(response)
  if 'error' in body: raise RuntimeError(body['error'])
  return body['result']
 def wait(self,predicate,timeout=5):
  end=time.monotonic()+timeout
  while time.monotonic()<end:
   value=predicate()
   if value:return value
   time.sleep(.05)
  self.fail('Timed out; evidence: '+str(self.home))
 def snapshot(self): return self.rpc('snapshot')
 def inputs(self):
  return [json.loads(line) for line in (self.home/'pi-input.jsonl').read_text().splitlines()]

def send(**packet):
    print(json.dumps(packet), flush=True)


def codex(home, mode):
    assert not any(k.startswith(("JELLI_", "PERSONAL_", "TIDEPOOL_")) for k in os.environ if k not in ("JELLI_ENGINE", "TIDEPOOL_ENGINE"))
    for line in sys.stdin:
        packet = json.loads(line)
        method, params = packet.get("method"), packet.get("params", {})
        if method == "initialize":
            send(id=packet["id"], result={})
        elif method == "account/read":
            send(id=packet["id"], result={"account": {"type": "apiKey"}})
        elif method in ("thread/start", "thread/resume"):
            if method == "thread/resume":
                assert params["threadId"] == "fixture-thread"
                (home / "resumed").touch()
                if mode == "writer-wait":
                    until((home / "release").exists, "allow writer rejection", 12)
                if mode in ("active-writer", "writer-wait"):
                    send(id=packet["id"], error={"code": -1, "message": "thread fixture-thread already has an active writer"})
                    continue
            send(id=packet["id"], result={"sandbox": {"type": "readOnly"},
                 "approvalsReviewer": "user", "approvalPolicy": "on-request",
                 "thread": {"id": "fixture-thread"}})
        elif method == "turn/start":
            (home / "last-prompt").write_text(params["input"][0]["text"])
            if "事项编号" in params["input"][0]["text"]:
                with (home / "effects").open("a") as f:
                    f.write("effect\n")
                if mode == "lose-receipt":
                    return
                if mode == "hold-before-id":
                    continue
            send(id=packet["id"], result={"turn": {"id": "fixture-turn"}})
            if mode == "messages":
                for key in ("FIRST", "LAST"):
                    for delta in (key[:2], key[2:]):
                        send(method="item/agentMessage/delta", params={"itemId": key, "delta": delta})
                    for _ in range(2):
                        send(method="item/completed", params={"item": {"type": "agentMessage", "id": key, "text": key}})
                send(method="turn/completed", params={"turn": {"id": "fixture-turn", "status": "completed"}})
                continue
            if mode == "hold-running":
                continue
            if mode == "tools":
                send(id=42, method="item/tool/call", params={"tool": "agent_list", "arguments": {}})
                continue
            send(method="item/completed", params={"item": {"type": "agentMessage", "text": "OK"}})
            send(method="turn/completed", params={"turn": {"id": "fixture-turn", "status": "completed"}})
        elif packet.get("id") == 42:
            assert packet["result"]["success"] and "Fixture" in packet["result"]["contentItems"][0]["text"]
            send(id=43, method="item/commandExecution/requestApproval", params={"command": "fixture"})
        elif packet.get("id") == 43:
            assert packet["result"]["decision"] == "decline"
            send(id=44, method="item/permissions/requestApproval", params={"permissions": {"network": {"enabled": True}, "fs": None}})
        elif packet.get("id") == 44:
            assert packet["result"] == {"scope": "turn", "permissions": {"network": {"enabled": True}}}
            send(method="turn/completed", params={"turn": {"id": "fixture-turn", "status": "completed"}})
        elif method == "turn/interrupt":
            send(id=packet["id"], result={})
            send(method="turn/completed", params={"turn": {"id": "fixture-turn", "status": "interrupted"}})


def pi(home, mode):
    for line in sys.stdin:
        v = json.loads(line)
        with (home / "inputs").open("a") as f:
            f.write(json.dumps(v) + "\n")
        if mode == "connect-stall":
            continue
        if v["type"] == "get_state":
            send(type="response", id="state", success=True, data={})
        elif v["type"] == "prompt":
            send(type="message_start", message={"role": "assistant"})
            if mode != "turn-stall":
                send(type="agent_settled", aborted=False)


class ProtocolFaults(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.program = self.home / "peer"
        self.program.write_text("#!" + sys.executable + "\n" +
            f"import sys, runpy\nsys.path.insert(0,{str(Path(__file__).resolve().parent)!r})\n"
            f"runpy.run_path({str(Path(__file__).resolve())!r},run_name='fixture')\n")
        self.program.chmod(0o700)
        self.mode = self.home / "mode"

    def start(self, mode, kernel="codex"):
        self.mode.write_text(mode)
        self.ctx = running(self.home)
        self.rpc = self.ctx.__enter__()
        self.addCleanup(self.stop)
        view = self.rpc("snapshot")
        if view["setup"] != "ready":
            cfg = dict(view["settings"], kernel="codex", codex_path=str(self.program), pi_path=str(self.program))
            connect_assistant(self.rpc, cfg, "Fixture")
            if kernel == "pi":
                self.rpc("settings", **dict(cfg, name="Fixture", kernel="pi"))

    def stop(self):
        if self.ctx:
            self.ctx.__exit__(None, None, None)
            self.ctx = None

    def test_completed_messages_survive_restart(self):
        self.start("messages")
        self.rpc("chat", id="first", text="A")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "complete", 5)
        messages = self.rpc("snapshot")["messages"]
        self.assertEqual([m["text"] for m in messages], ["A", "FIRST", "LAST"])
        self.assertEqual(messages[1]["id"], "reply:first")
        self.stop()
        self.start("messages")
        self.assertEqual(self.rpc("snapshot")["messages"], messages)

    def test_writer_conflict_can_retry_after_restart(self):
        self.start("complete")
        self.rpc("chat", id="first", text="first")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "first reply", 8)
        self.mode.write_text("active-writer")
        self.rpc("chat", id="blocked", text="retry me")
        until(lambda: self.rpc("snapshot")["main_status"] == "error", "writer conflict", 8)
        failed = self.rpc("snapshot")["messages"][-1]
        self.assertEqual(failed["status"], "not_sent")
        self.assertIn("active writer", failed["status_detail"])
        self.stop()
        self.start("complete")
        self.assertEqual(self.rpc("snapshot")["messages"][-1], failed)
        self.rpc("resume_guidance", id="blocked")
        self.rpc("resume_guidance", id="blocked")
        until(lambda: any(m["id"] == "reply:blocked" for m in self.rpc("snapshot")["messages"]), "retry", 8)
        messages = self.rpc("snapshot")["messages"]
        self.assertEqual([m["text"] for m in messages], ["first", "OK", "retry me", "OK"])

    def blocked_thread(self):
        self.start("complete")
        self.rpc("chat", id="first", text="history")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "first reply", 8)
        self.mode.write_text("active-writer")
        self.rpc("chat", id="blocked", text="retry me")
        until(lambda: self.rpc("snapshot")["main_status"] == "error", "writer conflict", 8)
        (self.home / "resumed").unlink()
        return self.rpc("snapshot")

    def test_paused_follow_up_after_writer_conflict(self):
        self.start("complete")
        self.rpc("chat", id="first", text="history")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "first reply", 8)
        self.mode.write_text("writer-wait")
        self.rpc("chat", id="original", text="original request")
        until((self.home / "resumed").exists, "thread handshake", 8)
        self.rpc("chat", id="follow", text="follow-up")
        (self.home / "release").touch()
        until(lambda: self.rpc("snapshot")["main_status"] == "error", "writer conflict", 8)
        before = self.rpc("snapshot")
        self.assertEqual(before["messages"][-1]["status"], "paused")
        self.mode.write_text("active-writer")
        with self.assertRaisesRegex(ValueError, "active writer"):
            self.rpc("recover_session", session=before["pi_session"], fresh=False)
        self.rpc("recover_session", session=before["pi_session"], fresh=True)
        self.assertEqual(self.rpc("snapshot")["messages"], before["messages"])
        self.rpc("resume_guidance", id="follow")
        until(lambda: any(m["id"] == "reply:follow" for m in self.rpc("snapshot")["messages"]), "retry", 8)
        prompt = (self.home / "last-prompt").read_text()
        self.assertIn("history", prompt)
        self.assertEqual(prompt.count("follow-up"), 1)

    def test_reconnect_checks_original_thread_without_replay(self):
        before = self.blocked_thread()
        session = before["pi_session"]
        with self.assertRaisesRegex(ValueError, "active writer"):
            self.rpc("recover_session", session=session, fresh=False)
        self.assertTrue((self.home / "resumed").exists())
        self.assertEqual(self.rpc("snapshot")["error"], before["error"])
        self.mode.write_text("complete")
        self.rpc("recover_session", session=session, fresh=False)
        after = self.rpc("snapshot")
        self.assertEqual(after["pi_session"], session)
        self.assertEqual(after["main_status"], "idle")
        self.assertEqual(after["messages"], before["messages"])

    def test_new_session_preserves_history_and_waits_for_resend(self):
        before = self.blocked_thread()
        session = before["pi_session"]
        self.rpc("recover_session", session=session, fresh=True)
        with self.assertRaises(ValueError):
            self.rpc("recover_session", session=session, fresh=True)
        self.stop()
        self.start("active-writer")
        after = self.rpc("snapshot")
        self.assertNotEqual(after["pi_session"], session)
        self.assertEqual(after["messages"], before["messages"])
        self.assertEqual(after["main_agent_id"], before["main_agent_id"])
        self.rpc("resume_guidance", id="blocked")
        until(lambda: any(m["id"] == "reply:blocked" for m in self.rpc("snapshot")["messages"]), "retry", 8)
        self.assertFalse((self.home / "resumed").exists())
        self.assertEqual([m["text"] for m in self.rpc("snapshot")["messages"]], ["history", "OK", "retry me", "OK"])
        prompt = (self.home / "last-prompt").read_text()
        self.assertIn("history", prompt)
        self.assertEqual(prompt.count("retry me"), 1)

    def dispatch(self):
        return self.rpc("task_start", title="Fault fixture", goal="Write marker")["id"]

    def status(self, tid, expected, timeout=8):
        until(lambda: self.rpc("task_read", id=tid)["status"] == expected, expected, timeout)

    def check_unknown(self, tid):
        self.status(tid, "unknown", 16)
        with self.assertRaisesRegex(ValueError, "核查"):
            self.rpc("task_continue", id=tid, goal="Do not replay")
        self.stop()
        self.start("complete")
        self.status(tid, "unknown")
        queued = self.dispatch()
        until(lambda: self.rpc("snapshot")["main_status"] == "waiting", "directory held", 5)
        self.status(queued, "queued")
        self.assertEqual((self.home / "effects").read_text().splitlines(), ["effect"])

    def test_lost_receipt_is_unknown_and_never_replayed(self):
        self.start("lose-receipt")
        self.check_unknown(self.dispatch())

    def test_unknown_holds_directory_after_daemon_restart(self):
        self.start("hold-running")
        tid = self.dispatch()
        until((self.home / "effects").exists, "native effect", 5)
        self.stop()
        self.start("complete")
        self.check_unknown(tid)

    def test_stop_before_turn_ack_keeps_uncertainty(self):
        self.start("hold-before-id")
        tid = self.dispatch()
        until((self.home / "effects").exists, "native effect", 5)
        self.rpc("task_stop", id=tid)
        self.check_unknown(tid)

    def test_successful_task_can_continue_and_run_once_per_revision(self):
        self.start("complete")
        tid = self.dispatch()
        self.status(tid, "review")
        bindings = list((self.home / "agents" / tid).glob("codex-*.json"))
        self.assertEqual(len(bindings), 1)
        binding = json.loads(bindings[0].read_text())
        tools = json.loads((ROOT / "extensions/tools.json").read_text())
        schema = json.dumps(tools, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        self.assertEqual(binding["tool_schema"], hashlib.sha256(schema.encode()).hexdigest())
        self.rpc("task_continue", id=tid, goal="A new explicit request")
        self.status(tid, "review")
        self.assertEqual(self.rpc("task_read", id=tid)["revision"], 2)
        self.assertEqual((self.home / "effects").read_text().splitlines(), ["effect", "effect"])
        self.assertTrue((self.home / "resumed").exists())

    def test_dynamic_tool_and_approval_decisions(self):
        self.start("tools")
        self.rpc("chat", id="tools", text="tools")
        seen = set()
        for decision in ("decline", "accept"):
            approval = until(lambda: next((a for a in self.rpc("snapshot")["approvals"]
                                           if a["status"] == "pending" and a["id"] not in seen), None), "approval", 5)
            seen.add(approval["id"])
            self.rpc("approval", id=approval["id"], decision=decision)
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "tools complete", 5)
        self.assertEqual(self.rpc("snapshot")["messages"][0]["status"], "sent")

    def test_interrupted_legacy_queue_is_not_replayed(self):
        self.start("hold-running")
        tid = self.dispatch()
        until((self.home / "effects").exists, "native effect", 5)
        self.stop()
        with sqlite3.connect(self.home / "jelli.sqlite") as db:
            data = json.loads(db.execute("select body from agents_workspace").fetchone()[0])
            data.pop("uncertain_dirs", None)
            db.execute("update agents_workspace set body=?", (json.dumps(data),))
        self.start("complete")
        self.check_unknown(tid)

    def stalled_pi(self, mode, action):
        self.start(mode, "pi")
        self.rpc("chat", id="first", text="First input")
        path = self.home / "inputs"
        until(lambda: path.exists() and ("prompt" if mode == "turn-stall" else "get_state") in path.read_text(), "Pi request", 5)
        if action == "restart":
            self.stop()
            self.start("complete")
        else:
            if action == "stop":
                self.rpc("main_stop")
            until(lambda: self.rpc("snapshot")["main_status"] in ("error", "idle"), "stop or timeout", 30)
        first = next(m for m in self.rpc("snapshot")["messages"] if m["id"] == "first")
        self.assertEqual(first["status"], "interrupted" if mode == "turn-stall" else
                         "not_sent" if action == "timeout" else "cancelled")
        self.mode.write_text("complete")
        self.rpc("chat", id="second", text="New input")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle" and "second" in path.read_text(), "new input", 6)
        self.assertEqual(path.read_text().count('"first"'), int(mode == "turn-stall"))

    def test_connect_stall_can_be_reconnected(self):
        self.stalled_pi("connect-stall", "stop")

    def test_busy_stop_reconnect_preserves_unknown_input(self):
        self.stalled_pi("turn-stall", "restart")

    def test_stop_timeout_exposes_error_then_reconnects(self):
        self.stalled_pi("turn-stall", "stop")

    def test_connection_timeout_is_recoverable(self):
        self.stalled_pi("connect-stall", "timeout")


if __name__ == 'fixture':
    home = Path.cwd().parent
    (codex if 'app-server' in sys.argv else pi)(home, (home / "mode").read_text())
elif __name__ == '__main__':
    unittest.main()
