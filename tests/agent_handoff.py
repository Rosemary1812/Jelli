"""Switch a real delegating agent's kernel before its worker returns."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

from agent_workspace import DAEMON, ROOT, connect_assistant, until


def main():
    home = Path(tempfile.mkdtemp(prefix="handoff-", dir=ROOT / ".local"))
    env = dict(os.environ, PERSONAL_HOME=str(home))
    print(home, flush=True)
    with (home / "daemon.log").open("w") as log:
        daemon = subprocess.Popen([DAEMON], env=env, stdout=log, stderr=log)
    def rpc(method, **params):
        return json.loads(subprocess.check_output([DAEMON, "rpc", method, json.dumps(params)], env=env))
    try:
        until(lambda: (home / "endpoint.json").exists(), "daemon started", 10)
        original = rpc("snapshot")
        main_id = original["main_agent_id"]
        cfg = original["settings"]
        workspace = home / "project"
        workspace.mkdir()
        cfg.update(name="小满同学", kernel="codex", workspace=str(workspace))
        connect_assistant(rpc, cfg, "小满同学")
        rpc("chat", agentId=main_id, id=str(uuid.uuid4()), text="请用记忆工具记住这条偏好：偏好薄荷绿。原话请如实记录。")
        until(lambda: rpc("snapshot")["main_status"] == "idle" and ("薄荷绿" in rpc("memory_read")["content"]), "source-backed memory saved")
        member = rpc("agent_create", agentId=main_id, name="阿青", duty="核验资料", kernel="codex")
        tid = rpc("task_start", agentId=main_id, target_id=member["id"], title="交接测试",
                  goal="请回复一个词：薄荷。")["id"]
        # Change only after the assigned turn was durably accepted for processing.
        until(lambda: any(t["id"] == tid and t["status"] == "running" for t in rpc("snapshot")["tasks"]), "worker started")
        rpc("settings", agentId=main_id, **{**cfg, "kernel": "claude"})
        assert rpc("snapshot")["settings"]["name"] == "小满同学"
        assert "薄荷绿" in rpc("memory_read")["content"]
        def received():
            view = rpc("snapshot")
            if view["error"]:
                raise RuntimeError(view["error"])
            return next((t for t in view["tasks"] if t["id"] == tid and t["status"] == "completed"), None)
        done = until(received, "new kernel reviews the existing worker's report")
        assert done["assignee_id"] == member["id"] and "薄荷" in done["result"]
        view = rpc("snapshot")
        links = [m for m in view["messages"] if m["role"] == "agent" and m["related_task_id"] == tid]
        assert links and all(not m["text"] for m in links)
        queued = {e["detail"]["id"] for e in rpc("events", task_id=tid)
                  if e["kind"] == "message" and e["detail"]["status"] == "queued"}
        reports = [m for m in links if m["id"] in queued]
        assert len(reports) == 1
        result = {"main_identity_preserved": main_id == view["main_agent_id"], "kernel": view["settings"]["kernel"],
                  "task": tid, "reports": len(reports), "reviewed": bool(done["review"])}
        assert all(result.values())
        (home / "verified.json").write_text(json.dumps(result))
        print(result)
    finally:
        daemon.terminate()
        daemon.wait(timeout=10)


if __name__ == "__main__":
    main()
