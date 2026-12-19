"""Exercise one signed-in coordinator with real model calls and isolated sample questions.

Usage: python3 tests/channel_live.py codex [--multi | --conversation]  (or claude, pi, ...).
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


def conversation(rpc):
    worker = rpc("agent_create", name="南星")["id"]
    rpc("chat", agentId=worker, id=str(uuid.uuid4()),
        text="你负责明天读书交流会，用户必须本人决定主题「小说」还是「传记」。请在请示频道发起一次提问并等待决定。只做讨论，不创建文件或任务，不发外部消息。")

    def ready():
        channel = rpc("channel_read")
        snapshot = rpc("snapshot", agentId=worker)
        if channel["error"] or snapshot["error"]:
            raise RuntimeError(channel["error"] or snapshot["error"])
        if (channel["messages"] and not channel["busy"] and snapshot["main_status"] == "idle"
                and not snapshot["queued_session_count"]):
            return channel

    channel = until(ready, "agent question", 150)
    question = channel["messages"][0]
    assert question["agent_id"] == worker and question["status"] == "pending", question
    for text, status in [
        ("南星，你为什么会考虑传记？先解释一下，主题还没定。", "pending"),
        ("那读小说吧，主题就这么定了，不用做其他准备。", "answered"),
    ]:
        rpc("channel_send", text=text, visible_seq=channel["sequence"], request_id=str(uuid.uuid4()))
        channel = until(ready, "channel and recipient", 180)
        messages = channel["messages"]
        assert messages[0]["status"] == status, messages
        if status == "pending":
            assert any(m["role"] == "assistant" and not m["question_id"] and m["text"]
                       for m in messages[1:]), messages
        else:
            assert "小说" in messages[0]["answer"], messages
    print("PASS agent question, follow-up without approval and final answer")


def verify(kernel, home, multi, interactive):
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
            assert row["agent_id"] == owners[question], row
            if choice:
                assert row["status"] == "answered" and choice in row["answer"], row
            else:
                assert row["status"] == "pending" and not row["answer"], row
        assert sum(m["role"] == "user" for m in messages) == 1
        assert len(rpc("snapshot")["agents"]) == len(set(owners.values()))
        sent = next(m for m in messages if m["role"] == "user")["deliveries"]
        assert len(sent) == 2 and all(d["kind"] == "answer" for d in sent), sent
        for question, choice in picks.items():
            if choice:
                assert any(d["agent_id"] == owners[question] and choice in d["text"] for d in sent), sent
        if multi:
            for delivery in sent:
                assert sum(v in delivery["text"] for v in picks.values() if v) == 1, delivery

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
        rpc("channel_set_enabled", enabled=True)
        if interactive:
            return conversation(rpc)
        main = rpc("snapshot")["main_agent_id"]
        owners = {q: main for q in picks}
        if multi:
            for q, name in zip((q for q, choice in picks.items() if choice), ["阿澜", "墨墨"]):
                owners[q] = rpc("agent_create", name=name)["id"]
        for question, aid in owners.items():
            rpc("task_ask", agentId=aid, question=question, channel=True)
        channel = rpc("channel_read")
        assert len(channel["messages"]) == len(picks), channel
        print(kernel, "published", len(picks), "questions from", len(set(owners.values())), "agents", flush=True)
        request = dict(
            request_id=str(uuid.uuid4()), visible_seq=channel["sequence"],
            text="标题用黑体吧，封面我选海星。开场还没想好，那件事保留待答。只答复这两条请示，无需创建任务或实际制作。",
        )
        rpc("channel_send", **request)
        messages = until(completed, "channel processing", 150)
        check(messages)
        print(kernel, "two decisions delivered; unrelated question remains open", flush=True)
        for aid in set(owners.values()):
            def drained():
                snapshot = rpc("snapshot", agentId=aid)
                if snapshot["error"]:
                    raise RuntimeError(snapshot["error"])
                return snapshot["main_status"] == "idle" and not snapshot["queued_session_count"]
            until(drained, "recipient completion", 180)
        delivered = until(completed, "results", 30)
        check(delivered)
        results = next(m for m in delivered if m["role"] == "user")["deliveries"]
        assert all(d["status"] == "sent" for d in results), results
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
        verify(sys.argv[1], Path(tmp), "--multi" in sys.argv[2:], "--conversation" in sys.argv[2:])
