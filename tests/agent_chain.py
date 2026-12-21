"""Prove a delegated agent can delegate and return its child's actual answer."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

from agent_workspace import DAEMON, ROOT, connect_assistant, until


def main():
    home = Path(tempfile.mkdtemp(prefix="chain-", dir=ROOT / ".local"))
    env = dict(os.environ, JELLI_HOME=str(home))
    print(home, flush=True)
    with (home / "daemon.log").open("w") as log:
        daemon = subprocess.Popen([DAEMON], env=env, stdout=log, stderr=log)
    def rpc(method, **params):
        return json.loads(subprocess.check_output([DAEMON, "rpc", method, json.dumps(params)], env=env))
    try:
        until(lambda: (home / "endpoint.json").exists(), "startup", 10)
        m = rpc("snapshot")
        project = home / "project"
        project.mkdir()
        marker = uuid.uuid4().hex
        (project / "answer.txt").write_text(marker)
        connect_assistant(rpc, {**m["settings"], "kernel":"codex", "workspace":str(project)}, "小满")
        designer = rpc("agent_create", name="阿青", duty="把资料核验委派给开发 Agent 并汇报其验证结果", kernel="claude")
        developer = rpc("agent_create", name="开发", duty="读取指定项目文件并报告内容", kernel="codex")
        parent = rpc("task_start", target_id=designer["id"], title="核验资料", goal="请把读取 answer.txt 的任务委派给已有的开发 Agent。收到开发 Agent 报告后审阅并把文件中原样的验证字符串交回小满。")["id"]
        def done():
            main_view = rpc("snapshot")
            task = next(t for t in main_view["tasks"] if t["id"] == parent)
            if task["status"] in ("failed","unknown"):
                raise RuntimeError(task["error"])
            if task["status"] == "completed":
                child = next(t for t in rpc("snapshot",agentId=designer["id"])["tasks"] if t["parent_id"] == parent)
                assert child["assignee_id"] == developer["id"] and child["status"] == "completed", child["status"]
                assert marker in child["result"] and marker in task["result"]
                return {"parent":task["id"],"child":child["id"],"verified":True}
        result = until(done, "three agents deliver the actual project value", seconds=420)
        (home / "verified.json").write_text(json.dumps(result))
        print(result, flush=True)
    finally:
        daemon.terminate()
        daemon.wait(timeout=10)


if __name__ == "__main__":
    main()
