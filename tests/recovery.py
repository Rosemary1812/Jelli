#!/usr/bin/env python3
"""Exercise the real daemon with deterministic protocol faults, without model calls."""
from legacy_workspace import write_legacy_workspace
from concurrent.futures import ThreadPoolExecutor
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
from local_setup import LOCAL_RPC, running

ROOT = Path(__file__).resolve().parent.parent
BINARY = ROOT / 'target/debug/jelli-daemon'

FAKE_PI = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
home=pathlib.Path(__file__).resolve().parent
p=home/'pi-launches'
# Setup and reconnect probes must not consume the first real turn.
n=0 if '--no-session' in sys.argv else (int(p.read_text())+1 if p.exists() else 1)
if n: p.write_text(str(n))
model={'provider':'fixture','id':'local'}
mode=(home/'pi-mode').read_text()
def emit(v): print(json.dumps(v),flush=True)
for line in sys.stdin:
 v=json.loads(line)
 with (home/'pi-input.jsonl').open('a') as f: f.write(json.dumps({'launch':n,**v})+'\n')
 if n==1 and mode=='connect-stall': continue
 if v.get('type')=='get_state': emit({'id':v['id'],'type':'response','success':True,'data':{'model':model}})
 elif v.get('type')=='get_available_models': emit({'id':v['id'],'type':'response','success':True,'data':{'models':[model]}})
 elif v.get('type')=='prompt':
  if n==1 and mode in ('turn-stall','turn-stop'):
   emit({'type':'response','command':'prompt','success':True})
   emit({'type':'message_start','message':{'role':'assistant'}})
   emit({'type':'message_update','assistantMessageEvent':{'type':'text_delta','delta':'partial'}})
   emit({'type':'message_end','message':{'role':'assistant'}})
   continue
  emit({'id':v.get('id'),'type':'response','command':'prompt','success':True,'data':{'disposition':'handled'}})
  if mode in ('turn-stall','turn-stop'): emit({'type':'agent_settled','aborted':False})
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
    resumes = 0
    assert not any(k.startswith(("JELLI_", "PERSONAL_", "TIDEPOOL_")) for k in os.environ if k not in ("JELLI_ENGINE", "TIDEPOOL_ENGINE"))
    for line in sys.stdin:
        packet = json.loads(line)
        method, params = packet.get("method"), packet.get("params", {})
        if method in ("thread/start", "thread/resume", "thread/fork", "thread/unsubscribe", "turn/start"):
            with (home / "codex-calls").open("a") as log:
                log.write(json.dumps([method, params.get("threadId"), params.get("model")]) + "\n")
        if method == "initialize":
            send(id=packet["id"], result={})
        elif method == "account/read":
            send(id=packet["id"], result={"account": {"type": "apiKey"}})
        elif method == "model/list":
            send(id=packet["id"], result={"data": [{"model": "selected-model"}]})
        elif method == "thread/unsubscribe":
            send(id=packet["id"], result={"status": "unsubscribed"})
            if mode == "slow-close":
                time.sleep(.12)
                (home / "closed").touch()
            send(method="thread/closed", params={"threadId": params["threadId"]})
        elif method in ("thread/start", "thread/resume", "thread/fork"):
            thread = {"id": params.get("threadId", "fixture-thread")}
            if method == "thread/resume" and params["threadId"] != "fixture-fork":
                assert params["threadId"] == "fixture-thread"
                resumes += 1
                (home / "resumed").touch()
                if mode == "writer-wait":
                    until((home / "release").exists, "allow writer rejection", 12)
                if mode in ("active-writer", "writer-wait", "wrong-thread", "wrong-code") or (
                    mode == "transient-writer" and resumes < 3
                ):
                    source = "other" if mode == "wrong-thread" else "fixture-thread"
                    send(id=packet["id"], error={"code": -1 if mode == "wrong-code" else -32600,
                        "message": f"thread {source} already has an active writer"})
                    continue
            if method == "thread/fork":
                assert params["threadId"] == "fixture-thread" and params["deferGoalContinuation"]
                assert params["sandbox"] == "read-only" and params["approvalPolicy"] == "on-request"
                if mode == "fork-wait":
                    (home / "fork-open").touch()
                    until((home / "fork-release").exists, "finish fork", 10)
                if mode == "unsupported":
                    send(id=packet["id"], error={"code": -32601, "message": "fork unsupported"})
                    continue
                thread = {"id": "fixture-fork", "forkedFromId": "other" if mode == "bad-source" else "fixture-thread"}
            send(id=packet["id"], result={"sandbox": {"type": "dangerFullAccess" if mode == "bad-permission" else "readOnly"},
                 "model": "other" if mode == "bad-model" else params.get("model", "default"),
                 "approvalsReviewer": "user", "approvalPolicy": "on-request", "thread": thread})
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

    def start(self, mode, kernel="codex", model=""):
        self.mode.write_text(mode)
        self.ctx = running(self.home)
        self.rpc = self.ctx.__enter__()
        self.addCleanup(self.stop)
        view = self.rpc("snapshot")
        if view["setup"] != "ready":
            cfg = dict(view["settings"], kernel="codex", codex_path=str(self.program), pi_path=str(self.program), codex_model=model)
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

    def blocked_thread(self, model=""):
        self.start("complete", model=model)
        self.rpc("chat", id="first", text="history")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "first reply", 8)
        self.mode.write_text("active-writer")
        self.rpc("chat", id="blocked", text="retry me")
        until(lambda: self.rpc("snapshot")["main_status"] == "error", "writer conflict", 8)
        (self.home / "resumed").unlink()
        return self.rpc("snapshot")

    def calls(self, method):
        return [row[1:] for line in (self.home / "codex-calls").read_text().splitlines()
                if (row := json.loads(line))[0] == method]

    def test_wait_for_release_and_retry_only_the_resume_handshake(self):
        self.start("slow-close")
        self.rpc("chat", id="one", text="first")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "released", 8)
        self.assertTrue((self.home / "closed").exists())
        self.mode.write_text("transient-writer")
        self.rpc("chat", id="two", text="second")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "resumed", 8)
        self.assertEqual(self.calls("thread/resume"), [["fixture-thread", None]] * 3)
        self.assertEqual(len(self.calls("thread/start")), 1)
        self.assertFalse(self.calls("thread/fork"))
        self.assertEqual(len(self.calls("turn/start")), 2)

    def test_writer_requires_exact_code_and_thread(self):
        self.start("complete")
        self.rpc("chat", id="first", text="first")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "ready", 8)
        for count, mode in enumerate(("wrong-thread", "wrong-code"), 1):
            self.mode.write_text(mode)
            self.rpc("chat", id=mode, text="unsent")
            until(lambda: self.rpc("snapshot")["main_status"] == "error", "wrong writer", 8)
            current = self.rpc("snapshot")
            self.assertNotIn("active writer", current["error"])
            self.assertEqual(len(self.calls("thread/resume")), count)
            with self.assertRaises(ValueError):
                self.rpc("recover_session", session=current["pi_session"], fresh=False, fork=True)
            self.rpc("main_restart")
        self.assertEqual(len(self.calls("turn/start")), 1)
        self.assertFalse(self.calls("thread/fork"))

    def test_native_fork_is_explicit_durable_and_never_replays(self):
        before = self.blocked_thread(model="selected-model")
        self.assertEqual(len(self.calls("thread/resume")), 4)
        self.assertFalse(self.calls("thread/fork"))
        session = before["pi_session"]
        original = self.rpc("events", session_id=session)
        blocked = [e for e in original if e["kind"] == "message" and e["detail"]["id"] == "blocked"
                   and e["detail"]["status"] == "not_sent"]
        self.assertEqual(len(blocked), 1)
        self.assertFalse(any(e["kind"] == "session" and e["detail"]["action"] == "fork" for e in original))
        source = self.home / "agents" / before["main_agent_id"] / f"codex-{session}.json"
        old_bytes = source.read_bytes()
        with self.assertRaises(ValueError):
            self.rpc("recover_session", session=session, fresh=True, fork=True)
        self.mode.write_text("fork-wait")
        with ThreadPoolExecutor() as pool:
            fork = pool.submit(self.rpc, "recover_session", session=session, fresh=False, fork=True)
            until((self.home / "fork-open").exists, "fork started", 8)
            try:
                with self.assertRaises(ValueError):
                    self.rpc("recover_session", session=session, fresh=False, fork=True)
            finally:
                (self.home / "fork-release").touch()
            fork.result()
        self.assertEqual(self.calls("thread/fork"), [["fixture-thread", "selected-model"]])
        self.assertEqual(len(self.calls("turn/start")), 1)
        self.assertEqual(source.read_bytes(), old_bytes)
        self.stop()
        self.start("active-writer")
        after = self.rpc("snapshot")
        self.assertNotEqual(after["pi_session"], session)
        self.assertEqual(after["messages"], before["messages"])
        new = json.loads(source.with_name(f"codex-{after['pi_session']}.json").read_text())
        self.assertEqual(new["session"], "fixture-fork")
        self.assertEqual(new["tool_schema"], json.loads(old_bytes)["tool_schema"])
        self.rpc("resume_guidance", id="blocked")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "fork reply", 8)
        self.assertEqual(self.calls("thread/resume")[-1], ["fixture-fork", "selected-model"])
        self.assertEqual(self.calls("turn/start"), [["fixture-thread", "selected-model"],
                                                   ["fixture-fork", "selected-model"]])
        self.assertEqual((self.home / "last-prompt").read_text(), "retry me")
        events = self.rpc("events", session_id=after["pi_session"])
        forks = [e["detail"] for e in events if e["kind"] == "session" and e["detail"]["action"] == "fork"]
        self.assertEqual(len(forks), 1)
        self.assertEqual((forks[0]["source"], forks[0]["reason"]), ("user", "writer_conflict"))
        self.assertEqual(forks[0]["previous_session"], session)
        self.assertEqual((forks[0]["previous_thread"], forks[0]["thread"]), ("fixture-thread", "fixture-fork"))
        self.assertEqual(forks[0]["config"]["model"], "selected-model")
        self.assertEqual(forks[0]["handoff_chars"], 0)
        self.assertNotIn("retry me", json.dumps(events))

    def test_failed_fork_retains_source_and_unsent_text(self):
        before = self.blocked_thread(model="selected-model")
        for mode in ("unsupported", "bad-permission", "bad-model", "bad-source"):
            self.mode.write_text(mode)
            with self.assertRaises(ValueError):
                self.rpc("recover_session", session=before["pi_session"], fresh=False, fork=True)
            after = self.rpc("snapshot")
            for key in ("pi_session", "messages", "error", "main_status"):
                self.assertEqual(after[key], before[key])
        self.assertEqual(len(self.calls("thread/start")), 1)
        self.assertEqual(len(self.calls("turn/start")), 1)
        self.assertEqual(len(self.calls("thread/fork")), 4)

    def blocked_with_follow_up(self):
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
        return before

    def test_forked_follow_up_requires_native_binding(self):
        before = self.blocked_with_follow_up()
        self.rpc("recover_session", session=before["pi_session"], fresh=False, fork=True)
        branch = self.rpc("snapshot")
        binding = self.home / "agents" / before["main_agent_id"] / f"codex-{branch['pi_session']}.json"
        backup = binding.rename(binding.with_suffix(".backup"))
        self.rpc("resume_guidance", id="follow")
        until(lambda: self.rpc("snapshot")["main_status"] == "error", "missing fork", 8)
        self.assertEqual(self.rpc("snapshot")["messages"][-1]["status"], "paused")
        self.assertEqual(len(self.calls("thread/start")), 1)
        self.assertEqual(len(self.calls("turn/start")), 1)
        backup.rename(binding)
        self.rpc("resume_guidance", id="follow")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "fork restored", 8)
        self.assertEqual(self.calls("turn/start")[-1][0], "fixture-fork")
        self.assertEqual(len(self.calls("turn/start")), 2)

    def test_paused_follow_up_after_writer_conflict(self):
        before = self.blocked_with_follow_up()
        with self.assertRaisesRegex(ValueError, "active writer"):
            self.rpc("recover_session", session=before["pi_session"], fresh=False)
        self.rpc("recover_session", session=before["pi_session"], fresh=True)
        self.assertEqual(self.rpc("snapshot")["messages"], before["messages"])
        self.rpc("resume_guidance", id="follow")
        until(lambda: any(m["id"] == "reply:follow" for m in self.rpc("snapshot")["messages"]), "retry", 8)
        prompt = (self.home / "last-prompt").read_text()
        self.assertIn("history", prompt)
        self.assertEqual(prompt.count("follow-up"), 1)

    def test_writer_poll_is_scoped_single_attempt_and_never_resends(self):
        before = self.blocked_thread()
        self.assertIs(self.rpc("snapshot", probe=True).get("supports_writer_probe"), True)
        args = dict(session=before["pi_session"], fresh=False, expected_writer=before["error"])
        count = len(self.calls("thread/resume"))
        for change in (dict(expected_writer="thread stale already has an active writer"),
                       dict(fresh=True), dict(fork=True)):
            with self.assertRaises(ValueError):
                self.rpc("recover_session", **{**args, **change})
        self.assertEqual(len(self.calls("thread/resume")), count)
        with self.assertRaisesRegex(ValueError, "active writer"):
            self.rpc("recover_session", **args)
        self.assertEqual(len(self.calls("thread/resume")), count + 1)
        self.assertEqual(self.rpc("snapshot")["main_status"], "error")
        self.mode.write_text("complete")
        self.rpc("recover_session", **args)
        after = self.rpc("snapshot")
        self.assertEqual(after["main_status"], "idle")
        self.assertEqual(after["pi_session"], before["pi_session"])
        self.assertEqual(after["messages"], before["messages"])
        with self.assertRaises(ValueError):
            self.rpc("recover_session", **args)
        self.assertEqual(len(self.calls("turn/start")), 1)
        events = [e["detail"] for e in self.rpc("events", session_id=args["session"])
                  if e["kind"] == "session"]
        self.assertFalse(any(e["action"] == "reconnect_failed" for e in events))
        self.assertTrue(any(e["source"] == "adapter" and e["reason"] == "reconnect" for e in events))

    def test_reconnect_checks_original_thread_without_replay(self):
        before = self.blocked_thread()
        session = before["pi_session"]
        with self.assertRaisesRegex(ValueError, "active writer"):
            self.rpc("recover_session", session=session, fresh=False)
        self.assertTrue((self.home / "resumed").exists())
        self.assertEqual(self.rpc("snapshot")["error"], before["error"])
        failures = [e["detail"] for e in self.rpc("events", session_id=session)
                    if e["kind"] == "session" and e["detail"].get("reason") == "writer_conflict"]
        self.assertEqual(failures, [
            {"action": "resume_failed", "source": "adapter", "reason": "writer_conflict"},
            {"action": "reconnect_failed", "source": "user", "reason": "writer_conflict"},
        ])
        self.mode.write_text("complete")
        self.rpc("recover_session", session=session, fresh=False)
        after = self.rpc("snapshot")
        self.assertEqual(after["pi_session"], session)
        reconnects = [e["detail"] for e in self.rpc("events", session_id=session)
                      if e["kind"] == "session" and e["detail"].get("reason") == "reconnect"]
        self.assertEqual([(r["action"], r["source"]) for r in reconnects], [("reuse", "user")])
        self.assertEqual(after["main_status"], "idle")
        self.assertEqual(after["messages"], before["messages"])

    def test_handoff_follows_first_delivered_input_after_failed_handshake(self):
        self.start("complete")
        self.rpc("chat", id="first", text="prior history")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "first reply", 8)
        cfg = self.rpc("snapshot")["settings"]
        self.rpc("settings", **dict(cfg, kernel="pi"))
        self.rpc("settings", **cfg)
        self.mode.write_text("bad-permission")
        self.rpc("chat", id="unsent", text="retry later")
        until(lambda: self.rpc("snapshot")["main_status"] == "error", "handshake failed", 8)
        self.stop()
        self.start("complete")
        self.rpc("recover_session", session=self.rpc("snapshot")["pi_session"], fresh=False)
        self.rpc("chat", id="other", text="send first")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "other reply", 8)
        prompt = (self.home / "last-prompt").read_text()
        self.assertEqual(prompt.count("prior history"), 1)
        self.assertNotIn("retry later", prompt)
        self.assertTrue(prompt.endswith("send first"))
        self.rpc("resume_guidance", id="unsent")
        until(lambda: self.rpc("snapshot")["main_status"] == "idle", "original reply", 8)
        self.assertEqual((self.home / "last-prompt").read_text(), "retry later")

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
            write_legacy_workspace(db, data)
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

    def test_missing_process_releases_background_slot(self):
        from unittest.mock import patch
        with patch.dict(os.environ, JELLI_MAX_BACKGROUND_TASKS="1"):
            self.start("complete", "pi")
        backup = self.program.rename(self.home / "disabled")
        missing = self.dispatch()
        self.status(missing, "failed")
        self.assertFalse((self.home / "inputs").exists())
        backup.rename(self.program)
        replacement = self.dispatch()
        self.status(replacement, "review")
        # The owner can also receive a separate task report.
        packets = [json.loads(line) for line in (self.home / "inputs").read_text().splitlines()]
        prompts = [p["id"] for p in packets if p["type"] == "prompt"]
        self.assertNotIn(self.rpc("task_read", id=missing)["turn"], prompts)
        self.assertEqual(prompts.count(self.rpc("task_read", id=replacement)["turn"]), 1)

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
