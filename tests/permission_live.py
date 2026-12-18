"""Exercise real local engines in a disposable conversation and work directory.

Run after building personal-daemon: python3 tests/permission_live.py devin codex
The first argument supplies the connection; the second handles both test turns.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

from agent_workspace import DAEMON, connect_assistant, until


def verify(source, target):
    with tempfile.TemporaryDirectory(prefix="tidepool-permission-") as tmp:
        project = Path(tmp) / "project"
        project.mkdir()
        env = {**os.environ, "PERSONAL_HOME": tmp}
        daemon = subprocess.Popen([DAEMON], env=env, cwd=project)
        try:
            def rpc(method, **params):
                return json.loads(subprocess.check_output(
                    [DAEMON, "rpc", method, json.dumps(params)], env=env, text=True))

            until(lambda: (Path(tmp) / "endpoint.json").exists(), "daemon startup", 10)
            cfg = dict(rpc("snapshot")["settings"], kernel=source, name="Test", workspace=str(project))
            connect_assistant(rpc, cfg, "Test")
            rpc("set_permission", mode="ask")
            rpc("settings", **{**cfg, "kernel": target})
            assert rpc("snapshot")["permission_mode"] == "ask"

            for mode in ("ask", "full"):
                if mode == "full":
                    rpc("set_permission", mode=mode)
                mid = str(uuid.uuid4())
                marker = project / (mid + ".txt")
                rpc("chat", id=mid, text=(
                    f"Create {marker.name} in the current directory containing only OK. "
                    "Use an available tool. If denied, stop and report the denial."))

                def finished():
                    view = rpc("snapshot")
                    for approval in view["approvals"]:
                        if approval["status"] == "pending":
                            rpc("approval", id=approval["id"], decision="decline")
                    msg = next(m for m in view["messages"] if m["id"] == mid)
                    if msg["status"] in ("failed", "not_sent"):
                        raise RuntimeError(view["error"])
                    return (view["main_status"] == "idle" and
                            msg["status"] in ("sent", "cancelled") and view)

                result = until(finished, target + " " + mode, 120)
                assert result["effective_permission_mode"] == mode, result["permission_detail"]
                if mode == "full":
                    assert marker.read_text().strip() == "OK"
                else:
                    assert not marker.exists()
                print(f"PASS {source} -> {target}: {mode}", flush=True)
        finally:
            daemon.terminate()
            daemon.wait(timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source")
    parser.add_argument("target")
    args = parser.parse_args()
    verify(args.source, args.target)
