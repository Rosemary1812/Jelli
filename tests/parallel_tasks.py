"""Exercise parallel task dispatch through the daemon and ACP, or a signed-in local engine.

Run after cargo build -p jelli. Use --live codex (or --live devin) for two model calls.
"""
import argparse
import json
import os
from pathlib import Path
import re
import queue
import threading
import subprocess
import sys
import tempfile
import uuid

from agent_workspace import DAEMON, ROOT, connect_assistant, until


def emit(**packet):
    print(json.dumps({"jsonrpc": "2.0", **packet}), flush=True)


def peer(directory):
    """A real ACP subprocess with a file-controlled barrier per task."""
    session = str(uuid.uuid4())
    mode = "ask"
    modes = [{"id": k, "name": k} for k in ("ask", "full-access")]
    pending = None
    bridge = None

    def finish(prompt_id, reply):
        emit(method="session/update", params={"sessionId": session, "update": {
            "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": reply}}})
        emit(id=prompt_id, result={"stopReason": "end_turn"})

    def call_tool(name, arguments):
        call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": name, "arguments": arguments}}
        raw = subprocess.check_output([bridge["command"], *bridge["args"]],
                                      input=json.dumps(call) + "\n", text=True)
        result = json.loads(raw)["result"]
        assert not result.get("isError"), result

    # Windows select() only supports sockets. Read the ACP pipe on its own
    # thread so file-controlled events can still release a pending turn.
    inbox = queue.Queue()

    def read_input():
        with os.fdopen(os.dup(sys.stdin.fileno()), encoding="utf-8") as stream:
            for line in stream:
                inbox.put(line)
        inbox.put(None)

    threading.Thread(target=read_input, daemon=True).start()
    while True:
        if pending:
            key, prompt_id = pending
            if (directory / (key + ".disconnect")).exists():
                return
            if (directory / (key + ".release")).exists():
                finish(prompt_id, "DONE_" + key)
                pending = None
        try:
            line = inbox.get(timeout=0.05)
        except queue.Empty:
            continue
        if not line:
            return
        request = json.loads(line)
        method, rid = request.get("method"), request.get("id")
        params = request.get("params", {})
        if method == "initialize":
            emit(id=rid, result={"protocolVersion": 1, "agentCapabilities": {"loadSession": True}, "authMethods": []})
        elif method in ("session/new", "session/load"):
            session = params.get("sessionId", session)
            bridge = next(iter(params["mcpServers"]), None)
            emit(id=rid, result={"sessionId": session, "modes": {"availableModes": modes, "currentModeId": mode}})
        elif method == "session/set_mode":
            mode = params["modeId"]
            emit(id=rid, result={})
        elif method == "session/cancel" and pending:
            emit(id=pending[1], result={"stopReason": "cancelled"})
            pending = None
        elif method == "session/prompt":
            message = params["prompt"][-1]["text"].rsplit("\n\n当前输入：\n", 1)[-1]
            if message == "DISPATCH_PAIR":
                for name in ("first", "second"):
                    call_tool("task_start", {"title": name, "goal": "JOB-" + name})
                finish(rid, "已派发两项工作。")
                continue
            markers = re.findall(r"JOB-([a-z]+)", message)
            if message.startswith("以下是执行结果材料") or not markers:
                finish(rid, "收到。")
                continue
            key = markers[-1]
            if key == "continuity":
                call_tool("task_checkpoint", {"note": "PR 123, CI pending"})
            if key == "delivery":
                output = Path("交付说明.md")
                output.write_text("来自独立后台任务")
                call_tool("present_files", {"files": [{"path": str(output)}]})
                call_tool("present_pull_request", {"url": "https://github.com/example/demo/pull/5", "title": "Add feature"})
            record = {"session": session, "cwd": os.getcwd(), "permission": mode}
            with (directory / (key + ".jsonl")).open("a") as log:
                print(json.dumps(record), file=log)
            if key == "parent":
                call_tool("task_start", {"title": "child", "goal": "JOB-child"})
                finish(rid, "已委派子事项。")
                continue
            pending = key, rid
            if key == "approval":
                emit(id=919, method="session/request_permission", params={"sessionId": session,
                     "toolCall": {"toolCallId": key, "title": "检查项目"},
                     "options": [{"kind": k, "optionId": k, "name": k} for k in ("allow_once", "reject_once")]})
        elif method is None and rid == 919 and pending:
            finish(pending[1], params.get("outcome", {}).get("optionId") or request["result"]["outcome"]["optionId"])
            pending = None


class Run:
    def __init__(self, directory):
        self.home = directory
        self.data = directory / "data"
        self.project = directory / "project"
        self.project.mkdir()
        self.env = dict(os.environ, JELLI_HOME=str(self.data))
        subprocess.run(["git", "init", "-q", str(self.project)], check=True)
        subprocess.run(["git", "-C", str(self.project), "-c", "user.name=Fixture", "-c",
                        "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture"], check=True)
        self.log = (directory / "daemon.log").open("a")
        self.process = None

    def start(self):
        (self.data / "endpoint.json").unlink(missing_ok=True)
        self.process = subprocess.Popen([DAEMON], env=self.env, stdout=self.log, stderr=self.log)
        until(lambda: (self.data / "endpoint.json").exists(), "daemon startup", 10)

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            self.process.wait(10)

    def rpc(self, method, **args):
        result = subprocess.run([DAEMON, "rpc", method, json.dumps(args)], env=self.env,
                                capture_output=True, text=True, check=False)
        if result.returncode:
            raise RuntimeError(result.stderr)
        return json.loads(result.stdout)

    def connect(self, kernel):
        cfg = dict(self.rpc("snapshot")["settings"], kernel=kernel, workspace=str(self.project))
        if kernel == "custom":
            cfg.update(acp_name="受控引擎", acp_command=sys.executable,
                       acp_args=[str(Path(__file__).resolve()), "--peer", str(self.home)])
        connect_assistant(self.rpc, cfg, "小满")

    def wait(self, pred, label, seconds=30):
        def read():
            view = self.rpc("snapshot")
            return view if pred(view) else None
        return until(read, label, seconds)

    def task(self, name, **opts):
        return self.rpc("task_start", title=name, goal="JOB-" + name, **opts)["id"]

    def marks(self, name):
        path = self.home / (name + ".jsonl")
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def release(self, name):
        (self.home / (name + ".release")).touch()


def check(run):
    run.connect("custom")
    run.env["JELLI_MAX_BACKGROUND_TASKS"] = "1"
    run.stop()
    run.start()
    run.task("occupied", worktree=str(run.project))
    run.wait(lambda s: bool(run.marks("occupied")), "configured slot occupied")
    cancelled = run.task("cancelled", worktree=str(run.project))
    run.task("next", worktree=str(run.project))
    run.wait(lambda s: s["queued_session_count"] == 2, "tasks wait for configured slot")
    run.rpc("chat", id="foreground", text="JOB-foreground")
    run.wait(lambda s: bool(run.marks("foreground")), "foreground bypasses background budget")
    assert not run.marks("next") and not run.marks("cancelled")
    run.rpc("task_stop", id=cancelled)
    run.release("foreground")
    run.release("occupied")
    run.wait(lambda s: bool(run.marks("next")), "slot reused after completion")
    run.release("next")
    run.wait(lambda s: s["main_status"] == "idle" and all(t["status"] in ("review", "cancelled")
             for t in s["tasks"]), "budget drained")
    assert not run.marks("cancelled") and len(run.marks("next")) == 1
    print("PASS configured budget, queued cancellation, foreground chat and slot reuse")
    del run.env["JELLI_MAX_BACKGROUND_TASKS"]
    run.env.pop("PERSONAL_MAX_BACKGROUND_TASKS", None)  # Legacy environment alias
    run.stop()
    run.start()
    run.rpc("chat", id="pair", text="DISPATCH_PAIR")
    # Authorize only the two scripted requests made by the coordinator via MCP.
    for name in ("first", "second"):
        view = run.wait(lambda s: any(a["status"] == "pending" and a["method"] == "workspace/task_start"
                                      and name in a["detail"] for a in s["approvals"]), "approve " + name)
        approval = next(a for a in view["approvals"] if a["status"] == "pending")
        run.rpc("approval", id=approval["id"], decision="accept")
    view = run.wait(lambda s: s["running_session_count"] == 2 and s["main_status"] == "idle"
                    and all(run.marks(k) for k in ("first", "second")), "two parallel workers")
    tasks = {t["title"]: t["id"] for t in view["tasks"]}
    assert len(view["agents"]) == 1
    first, second = (run.marks(k)[0] for k in ("first", "second"))
    assert first["session"] != second["session"] and first["cwd"] != second["cwd"]
    assert Path(first["cwd"]).is_dir() and first["permission"] == second["permission"] == "ask"
    # Cross both former limits before releasing any worker. Keep the first two
    # isolated checkouts and dispatch the rest into one shared directory.
    extra = ("third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth")
    for name in extra:
        run.task(name, worktree=str(run.project))
    names = ("first", "second", *extra)
    view = run.wait(lambda s: s["running_session_count"] == 9 and all(run.marks(k) for k in names),
                    "nine concurrent sessions for one agent")
    assert view["queued_session_count"] == 0
    assert {t["assignee_id"] for t in view["tasks"]} == {view["main_agent_id"]}
    assert len({run.marks(k)[0]["session"] for k in names}) == 9
    assert all(Path(run.marks(k)[0]["cwd"]) == run.project.resolve() for k in extra)
    run.rpc("task_continue", id=tasks["first"], goal="JOB-amended")
    run.rpc("task_stop", id=tasks["second"])
    run.wait(lambda s: any(t["id"] == tasks["second"] and t["status"] == "cancelled" for t in s["tasks"]),
             "targeted stop")
    assert not run.marks("amended"), "the same session must finish its first turn before the next"
    run.release("first")
    run.wait(lambda s: bool(run.marks("amended")), "targeted supplement in original session")
    assert run.marks("amended")[0]["session"] == first["session"]
    run.release("amended")
    for name in extra:
        run.release(name)
    run.wait(lambda s: s["running_session_count"] == 0 and s["main_status"] == "idle" and
             any(t["id"] == tasks["first"] and "DONE_amended" in t["result"] for t in s["tasks"]), "final report")

    dev = run.task("continuity", development_key="fixture/123")
    run.wait(lambda s: bool(run.marks("continuity")), "development checkpoint via MCP")
    assert run.rpc("task_read", id=dev)["development"]["checkpoint"] == "PR 123, CI pending"
    run.release("continuity")
    run.wait(lambda s: any(t["id"] == dev and t["status"] == "review" for t in s["tasks"]),
             "requester receives development result")

    approval_id = run.task("approval", worktree=str(run.project))
    run.wait(lambda s: any(a["status"] == "pending" and a["task_id"] == approval_id
                           for a in s["approvals"]), "waiting for native approval")
    shared = run.task("shared", worktree=str(run.project))
    view = run.wait(lambda s: bool(run.marks("shared")) and
                    any(a["status"] == "pending" and a["task_id"] == approval_id for a in s["approvals"]),
                    "same-directory task starts during pending approval")
    waiting, running = (run.marks(k)[0] for k in ("approval", "shared"))
    assert waiting["session"] != running["session"]
    assert Path(waiting["cwd"]) == Path(running["cwd"]) == run.project.resolve()
    approval = next(a for a in view["approvals"] if a["status"] == "pending" and a["task_id"] == approval_id)
    run.rpc("approval", id=approval["id"], decision="decline")
    # The engine already observed this prompt when the daemon died. Never send it twice.
    run.stop()
    run.start()
    view = run.wait(lambda s: any(t["id"] == shared and t["status"] == "unknown" for t in s["tasks"]),
                    "interrupted task recovered")
    assert view["running_session_count"] == 0 and len(run.marks("shared")) == 1
    assert run.rpc("task_read", id=dev)["development"]["checkpoint"] == "PR 123, CI pending"
    try:
        run.task("continuity", development_key="fixture/123")
        raise AssertionError("repeated development task was dispatched")
    except RuntimeError as err:
        assert dev in str(err), err
    assert len(run.marks("continuity")) == 1
    held = run.task("held", worktree=str(run.project))
    tid = run.task("fault")
    view = run.wait(lambda s: bool(run.marks("fault")), "independent checkout after crash")
    assert next(t["status"] for t in view["tasks"] if t["id"] == held) == "queued"
    assert not run.marks("held")
    (run.home / "fault.disconnect").touch()
    run.wait(lambda s: any(t["id"] == tid and t["status"] in ("failed", "unknown") for t in s["tasks"]),
             "engine failure visible")
    run.stop()
    run.start()
    assert len(run.marks("shared")) == len(run.marks("fault")) == 1
    assert not run.marks("held")
    assert all(len(run.marks(k)) == 1 for k in names)
    print("PASS MCP dispatch, nine concurrent ACP sessions, permission inheritance, targeted follow-up/stop, "
          "same-directory concurrency, approval, report, crash recovery and disconnect")


def live(run, kernel):
    run.connect(kernel)
    tasks = {}
    for name in ("CORAL", "KELP"):
        marker = name + "_" + uuid.uuid4().hex[:8]
        task = run.rpc("task_start", title=name, goal=f"Only reply with {marker}. No tools or files needed.")
        tasks[task["id"]] = marker
    peak = 0

    def ready(s):
        nonlocal peak
        peak = max(peak, s["running_session_count"])
        for t in s["tasks"]:
            if t["id"] in tasks and t["status"] in ("failed", "unknown"):
                raise RuntimeError(t["error"])
        return all(any(t["id"] == tid and marker in t["result"] for t in s["tasks"]) for tid, marker in tasks.items())

    view = run.wait(ready, "real engine reports", 210)
    sessions = {t["session"] for t in view["tasks"] if t["id"] in tasks}
    assert len(sessions) == 2
    print(f"PASS {kernel}, two reports, two distinct task sessions, peak observed running={peak}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--peer", type=Path)
    parser.add_argument("--live", metavar="KERNEL")
    args = parser.parse_args()
    if args.peer:
        peer(args.peer)
    else:
        (ROOT / ".local").mkdir(exist_ok=True)
        folder = Path(tempfile.mkdtemp(prefix="parallel-", dir=ROOT / ".local"))
        print("Evidence:", folder, flush=True)
        run = Run(folder)
        try:
            run.start()
            live(run, args.live) if args.live else check(run)
        finally:
            run.stop()
            run.log.close()
