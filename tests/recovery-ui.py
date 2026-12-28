#!/usr/bin/env python3
"""Drive the real desktop and daemon offscreen with a deterministic Pi peer."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from agent_workspace import connect_assistant, until
from recovery import FAKE_PI, ROOT

sys.path.insert(0, str(ROOT / "scripts"))
from harness_build import DAEMON, artifacts
from harness_live import backend, project_at


def check(cli, pair, mode, suite, followup):
    with tempfile.TemporaryDirectory() as folder, backend(Path(folder), pair / DAEMON) as rpc:
        project = project_at(Path(folder))
        home = Path(folder) / "workspace"
        pi = home / "fake-pi"
        pi.write_text(FAKE_PI)
        pi.chmod(0o700)
        (home / "pi-mode").write_text(mode)
        settings = dict(rpc("snapshot")["settings"], kernel="pi", pi_path=str(pi))
        connect_assistant(rpc, settings, "小满")
        prompt = "帮我整理今天的项目进展。"
        rpc("chat", id="active-message", text=prompt)
        until(lambda: any(m["text"] == "partial" for m in rpc("snapshot")["messages"]),
              "first assistant message", 8)
        subprocess.run([ROOT / "scripts/nsh-isolated", cli, "test", project / suite, "--target", "macos"],
                       cwd=project.parent, env=dict(rpc.env, NSH_RUNTIME=str(pair)), check=True, timeout=60)
        until(lambda: rpc("snapshot")["main_status"] == "idle", "follow-up finished", 8)
        messages = rpc("snapshot")["messages"]
        expected = "cancelled" if mode == "turn-stop" else "interrupted"
        assert next(m for m in messages if m["id"] == "active-message")["status"] == expected
        assert [m["text"] for m in messages if m["role"] == "user"] == [prompt, followup]
        commands = [json.loads(line) for line in (home / "pi-input.jsonl").read_text().splitlines()]
        assert sum(v["type"] == "abort" for v in commands) == 1
        assert [(v["launch"], v["message"]) for v in commands if v["type"] == "prompt"] == [
            (1, prompt), (2, followup)]
        print("PASS", suite, "stopped once and sent only the new prompt on the replacement Pi")


if __name__ == "__main__":
    cli = os.environ.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))
    pair = artifacts(cli)
    check(cli, pair, "turn-stop", "StopReply.test.tsx", "主聊天草稿")
    check(cli, pair, "turn-stall", "Recovery.test.tsx", "重连后的新请求")
