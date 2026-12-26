"""Exercise the real Jelli daemon and engines in a fresh, isolated workspace."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
DAEMON = ROOT / "target/debug" / ("jelli-daemon.exe" if os.name == "nt" else "jelli-daemon")


def until(read, description, seconds=240):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = read()
        if value:
            return value
        time.sleep(0.25)
    raise TimeoutError(description)


def connect_assistant(rpc, settings, name):
    connection = rpc("connect_agent", **settings)
    rpc("complete_setup", **{**settings, "name": name, "connection": connection})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--primary", default="claude")
    parser.add_argument("--worker", default="codex")
    args = parser.parse_args()
    (ROOT / ".local").mkdir(exist_ok=True)
    run = Path(tempfile.mkdtemp(prefix="workspace-check-", dir=ROOT / ".local"))
    home = run / "data"
    env = {**os.environ, "JELLI_HOME": str(home), "JELLI_EXTENSION": str(ROOT / "extensions/coordinator.mjs")}
    def rpc(method, **fields):
        return json.loads(subprocess.check_output(
            [DAEMON, "rpc", method, json.dumps(fields, ensure_ascii=False)], env=env, text=True
        ))
    def chat(agent, message):
        rpc("chat", agentId=agent, id=str(uuid.uuid4()), text=message)
    def checked_snapshot(agent):
        view = rpc("snapshot", agentId=agent)
        if view["error"]:
            raise RuntimeError(view["error"])
        if agent == view["main_agent_id"]:
            for approval in view["approvals"]:
                if approval["status"] != "pending":
                    continue
                _, _, detail = approval["detail"].partition("\n")
                call = json.loads(detail) if detail else {}
                rule = call.get("_meta", {}).get("cognition.ai/permissionRule", "")
                if rule in {"mcp__jelli__" + tool for tool in (
                    "agent_create", "agent_list", "task_start", "task_review", "task_read"
                )}:
                    rpc("approval", agentId=agent, id=approval["id"], decision="accept")
        return view
    def start():
        (home / "endpoint.json").unlink(missing_ok=True)
        process = subprocess.Popen([DAEMON], cwd=ROOT, env=env, stdout=log, stderr=log)
        until(lambda: (home / "endpoint.json").exists(), "daemon startup", 10)
        return process
    print(home, flush=True)
    with (run / "daemon.log").open("a") as log:
        proc = start()
        try:
            view = rpc("snapshot")
            agent = view["main_agent_id"]
            assert view["setup"] == "new" and view["settings"]["name"] == "" and len(view["agents"]) == 1
            folder = run / "test-project"
            folder.mkdir()
            connect_assistant(rpc, {**view["settings"], "agentId": agent, "kernel": args.primary, "workspace": str(folder)}, "小满")
            marker = uuid.uuid4().hex
            write_tool = "使用 Write 工具（无需 Bash），" if args.worker == "claude" else ""
            chat(agent, f"创建名叫阿青的 Agent，职责是验证项目，内核选 {args.worker}。用创建返回的 ID 委派一项工作：{write_tool}在项目根目录写入 result.txt，文件内容只能为 {marker}。你自己不要写文件。收到报告后检查并接受事项。")
            def find_worker():
                roster = checked_snapshot(agent)["agents"]
                return next((item for item in roster if item["name"] == "阿青"), None)
            worker = until(find_worker, "agent creation")
            assert worker["kernel"] == args.worker
            def finished():
                w = checked_snapshot(worker["id"])
                for approval in w["approvals"]:
                    if approval["status"] != "pending":
                        continue
                    method, _, detail = approval["detail"].partition("\n")
                    request = json.loads(detail) if detail else {}
                    allowed = (
                        method == "Write"
                        and Path(request.get("file_path", "")).resolve() == folder / "result.txt"
                        and request.get("content") == marker
                    )
                    rpc("approval", agentId=worker["id"], id=approval["id"],
                        decision="accept" if allowed else "decline")
                    if not allowed:
                        print(f"Fixture declined {method}; only the designated file write is approved.", flush=True)
                view = checked_snapshot(agent)
                for task in view["tasks"]:
                    if task["assignee_id"] == worker["id"] and task["status"] == "completed":
                        assert any(t["id"] == task["id"] for t in w["tasks"])
                        return task
            task = until(finished, "delegation, real artifact, report and acceptance")
            assert (folder / "result.txt").read_bytes() == marker.encode()
            assert task["requester_id"] == agent and task["result"] and task["review"]
            until(lambda: checked_snapshot(agent)["main_status"] == "idle", "main settled")
            rpc("daemon_exit")
            proc.wait(timeout=10)
            proc = start()
            restored = checked_snapshot(agent)
            assert restored["main_agent_id"] == agent
            assert any(t["id"] == task["id"] and t["status"] == "completed" for t in restored["tasks"])
            report = {"primary": args.primary, "worker": args.worker, "task": task["id"], "passed": True}
            (home / "verified.json").write_text(json.dumps(report))
            print(json.dumps(report), flush=True)
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


if __name__ == "__main__":
    main()
