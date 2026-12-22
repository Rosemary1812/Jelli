import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from agent_workspace import DAEMON, ROOT, until

cli = os.getenv("JELLI_CLI", str(ROOT / "scripts/jelli"))


def call(*args, code=0, **env):
    p = subprocess.run(
        [cli, "--json", *args],
        capture_output=True,
        text=True,
        env={**os.environ, **env},
    )
    assert p.returncode == code, (args, p.stdout, p.stderr)
    return json.loads(p.stdout)


def rpc(method, **data):
    return json.loads(
        subprocess.check_output([DAEMON, "rpc", method, json.dumps(data)])
    )


def exit_when_idle():
    # sessions lists the visible assistants. A cancelled background worker
    # can still be completing its turn when those assistants are idle.
    def attempt():
        proc = subprocess.run([DAEMON, "rpc", "daemon_exit"], capture_output=True, text=True)
        if proc.returncode and "还有待处理回合" in proc.stderr:
            return False
        proc.check_returncode()
        return json.loads(proc.stdout) is True
    until(attempt, "background turns stopped", 15)


def run():
    link = Path(os.environ["JELLI_HOME"]) / "relative jelli"
    link.symlink_to(os.path.relpath(cli, link.parent.resolve()))
    config = json.loads(subprocess.check_output([link, "mcp-config"], cwd=ROOT))
    assert config == call("mcp-config")
    setup = [
        "agents",
        "create",
        "--kernel",
        "custom",
        "--name",
        "小满",
        "--command",
        sys.executable,
        "--args",
        json.dumps([str(ROOT / "tests/acp.py"), "fixture"]),
        "--request-id",
        "setup",
    ]
    agent = call(*setup)["id"]
    assert call(*setup)["id"] == agent
    assert call("agents", "show", agent)["name"] == "小满"
    second = call("agents", "create", "--name", "助手", "--request-id", "agent")
    assert call("agents", "create", "--name", "助手", "--request-id", "agent") == second
    call("agents", "edit", second["id"], "--name", "阿青")
    call("status", JELLI_ENGINE="1", code=1)
    call("status", TIDEPOOL_ENGINE="1", code=1)
    assert len(call("sessions", "list")) == 2
    sid = call("sessions", "start", "hello", "--request-id", "hello")["session_id"]
    # Exercise cancellation after the ACP session has actually been saved.
    until(lambda: any(a["status"] == "pending" for a in rpc("snapshot")["approvals"]),
          "first ACP permission request", 15)
    call("sessions", "send", sid, "follow up")
    call("sessions", "wait", sid, "--timeout", "0", code=124)
    call("sessions", "stop", sid)
    call("sessions", "wait", sid, "--timeout", "15")
    assert call("sessions", "read", sid, "--after", "1")["messages"]
    call("sessions", "stop", "bad", code=1)
    args = [
        "schedules",
        "create",
        "--in",
        "6s",
        "--prompt",
        "晒衣服",
        "--request-id",
        "once",
    ]
    once = call(*args)
    assert call(*args)["id"] == once["id"]
    rid = once["id"]
    assert call("schedules", "test", rid)["mode"] == "heartbeat"
    paused = call("schedules", "pause", rid)
    assert not paused["enabled"] and paused["state"] == "paused"
    resumed = call("schedules", "resume", rid)
    assert resumed["enabled"] and resumed["state"] == "active"
    until(lambda: call("schedules", "history", rid), "delivery", 10)
    result = until(lambda: call("schedules", "show", rid)["last_result"], "agent reply", 15)
    assert result == "执行成功", (result, call("schedules", "history", rid))
    missed = call("schedules", "create", "--in", "5s", "--mode", "standalone", "--prompt", "  重新连接  ")
    assert missed["mode"] == "standalone" and missed["prompt"] == "  重新连接  "
    revoked = call("schedules", "create", "--in", "6s", "--prompt", "取消验证")
    call("schedules", "cancel", revoked["id"])
    exit_when_idle()
    time.sleep(7)
    until(lambda: call("schedules", "history", missed["id"]), "catch-up", 10)
    assert not call("schedules", "history", revoked["id"])
    daily = call("schedules", "create", "--daily", "09:00", "--prompt", "整理新闻")[
        "id"
    ]
    call("schedules", "pause", daily)
    call("schedules", "create", "--daily", "09:00", "--prompt", "整理新闻", code=1)
    call("schedules", "resume", daily)
    call("schedules", "edit", daily, "--daily", "10:00", "--version", "1", code=1)
    change = ["schedules", "edit", daily, "--daily", "10:00", "--request-id", "edit"]
    assert call(*change) == call(*change)
    call("schedules", "cancel", daily)
    assert call("events", "list", "--schedule", rid)
    assert call("events", "list", "--session", sid)
    task = call(
        "tasks", "start", "--title", "检查", "--goal", "检查", "--target", second["id"]
    )["id"]
    call("tasks", "continue", task, "--goal", "补充")
    call("tasks", "stop", task)
    until(lambda: call("tasks", "read", task)["status"] == "cancelled", "cancel", 15)
    assert call("events", "list", "--task", task)
    rpc("shutdown")
    until(lambda: all(not r["busy"] for r in rpc("sessions")), "idle", 15)
    exit_when_idle()
    time.sleep(0.6)
    assert len(call("schedules", "history", rid)) == 1
    assert call("schedules", "show", daily)["state"] == "cancelled"
    assert call(*args)["id"] == rid
    print(
        "PASS installed CLI lifecycle, session targeting, delegation, event filters, scheduling and recovery"
    )


with tempfile.TemporaryDirectory() as home:
    os.environ["JELLI_HOME"] = home
    try:
        run()
    finally:
        rpc("shutdown")
        exit_when_idle()
