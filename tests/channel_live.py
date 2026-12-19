"""Exercise one signed-in coordinator with real model calls and isolated sample questions.

Usage: python3 tests/channel_live.py codex  (or claude, pi, ...).
Only test data is submitted to the model. No project or external actions are requested.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

from agent_workspace import DAEMON, ROOT, connect_assistant, until


def verify(kernel, home):
    daemon = Path(os.getenv("TEST_DAEMON", DAEMON)).resolve()
    extension = (daemon.parents[1] / "Resources" if daemon.parent.name == "MacOS" else ROOT) / "extensions/coordinator.mjs"
    env = dict(os.environ, PERSONAL_HOME=str(home), PERSONAL_EXTENSION=str(extension))
    project = home / "project"
    project.mkdir()

    def rpc(method, **params):
        return json.loads(subprocess.check_output(
            [daemon, "rpc", method, json.dumps(params, ensure_ascii=False)], env=env, timeout=90
        ))

    def start():
        (home / "endpoint.json").unlink(missing_ok=True)
        return subprocess.Popen([daemon], cwd=project, env=env)

    def completed():
        channel = rpc("channel_read")
        if channel["error"]:
            raise RuntimeError(channel["error"])
        return channel["messages"] if not channel["busy"] else None

    def check(messages):
        questions = {m["text"]: m for m in messages if m["question_id"]}
        for question, choice in picks.items():
            row = questions[question]
            if choice:
                assert row["status"] == "answered" and choice in row["answer"], row
            else:
                assert row["status"] == "pending" and not row["answer"], row
        assert sum(m["role"] == "user" for m in messages) == 1
        assert len(rpc("snapshot")["agents"]) == 1

    picks = {
        "展厅样稿的封面用海星还是章鱼？": "海星",
        "展厅样稿的开场是故事还是直接演示？": None,
        "展厅样稿的标题用宋体还是黑体？": "黑体",
    }
    if kernel == "pi":
        subprocess.run([daemon, "use-codex-login"], env=env, check=True)
    proc = start()
    try:
        until(lambda: (home / "endpoint.json").exists(), "daemon startup", 10)
        cfg = dict(rpc("snapshot")["settings"], kernel=kernel, workspace=str(project))
        if kernel == "pi":
            cfg.update(provider="openai-codex", model=os.getenv("TEST_PI_MODEL", "gpt-6.1-terra"))
        connect_assistant(rpc, cfg, "海月")
        for question in picks:
            rpc("task_ask", question=question, channel=True)
        channel = rpc("channel_read")
        assert len(channel["messages"]) == len(picks), channel
        print(kernel, "published", len(picks), "questions", flush=True)
        request = dict(
            request_id=str(uuid.uuid4()), visible_seq=channel["sequence"],
            text="标题用黑体吧，封面我选海星。开场还没想好，那件事保留待答。只答复这两条请示，无需创建任务或实际制作。",
        )
        rpc("channel_send", **request)
        messages = until(completed, "channel processing", 150)
        check(messages)
        print(kernel, "two decisions delivered; unrelated question remains open", flush=True)
        until(lambda: rpc("snapshot")["main_status"] == "idle", "recipient completion", 120)
        rpc("daemon_exit")
        proc.wait(timeout=10)
        proc = start()
        until(lambda: (home / "endpoint.json").exists(), "restart", 10)
        rpc("channel_send", **request)
        check(until(completed, "replay", 30))
        print(kernel, "restart and duplicate submission verified", flush=True)
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        verify(sys.argv[1], Path(tmp))
