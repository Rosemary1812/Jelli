"""Verify a background session's engine, permissions and file ownership across an engine switch."""
import json
from pathlib import Path
import tempfile

from parallel_tasks import Run


def check(run):
    run.connect("custom")
    other = run.rpc("agent_create", name="旁观者")["id"]
    run.rpc("set_permission", mode="full")
    owner = run.rpc("snapshot")["main_agent_id"]
    first = run.task("first")
    assert len({owner, first, other}) == 3
    run.wait(lambda s: s["running_session_count"] == 1 and run.marks("first"), "old engine started")
    first_turn = run.marks("first")[0]
    assert first_turn["permission"] == "full-access"

    # Each engine writes its observed sessions to its own directory.
    new_engine = run.home / "new-engine"
    new_engine.mkdir()
    settings = run.rpc("snapshot")["settings"]
    run.rpc("switch_engine", **dict(settings, acp_name="新连接", acp_args=[*settings["acp_args"][:-1], str(new_engine)]))
    run.rpc("set_permission", mode="ask")
    second = run.task("second")
    new_mark = new_engine / "second.jsonl"
    run.wait(lambda s: s["running_session_count"] == 2 and new_mark.exists(), "new engine beside old session")
    second_turn = json.loads(new_mark.read_text())
    assert second_turn["permission"] == "ask"
    assert second_turn["session"] != first_turn["session"] and second_turn["cwd"] != first_turn["cwd"]

    run.rpc("task_continue", id=first, goal="JOB-delivery")
    run.release("first")
    delivered = run.wait(lambda s: len(s["received_files"]) == 2 and run.marks("delivery"),
                         "original engine delivered the file and pull request")
    revision = run.marks("delivery")[0]
    assert revision == dict(first_turn, permission="ask")
    assert not (new_engine / "delivery.jsonl").exists()
    assert delivered["main_agent_id"] == owner
    delivery, pr = delivered["received_files"]
    assert (pr["related_task_id"], pr["related_agent_id"]) == (first, owner)
    item, = pr["content"]
    assert item["kind"] == "pull_request" and item["agent_id"] == owner
    assert json.loads(item["data"]) == {"url": "https://github.com/example/demo/pull/5", "title": "Add feature"}
    assert (delivery["role"], delivery["related_task_id"], delivery["related_agent_id"]) == ("assistant", first, owner)
    content, = delivery["content"]
    file, = json.loads(content["data"])["files"]
    assert content["agent_id"] == owner and file["name"] == "交付说明.md"
    assert Path(file["path"]).read_text() == "来自独立后台任务"
    assert not run.rpc("snapshot", agentId=other)["received_files"]

    run.release("delivery")
    (new_engine / "second.release").touch()
    run.wait(lambda s: all(any(t["id"] == task and expected in t["result"] for t in s["tasks"])
                           for task, expected in [(first, "DONE_delivery"), (second, "DONE_second")])
             and s["main_status"] == "idle" and s["running_session_count"] == 0, "both reports")
    engines = {row["engine"] for row in run.rpc("local_usage")}
    assert {"自定义 ACP · 受控引擎", "自定义 ACP · 新连接"} <= engines
    run.stop()
    run.start()
    assert run.rpc("snapshot")["received_files"] == [delivery, pr]
    assert not run.rpc("snapshot", agentId=other)["received_files"]


def main():
    with tempfile.TemporaryDirectory(prefix="aqua-switch-") as directory:
        run = Run(Path(directory))
        try:
            run.start()
            check(run)
        finally:
            run.stop()
            run.log.close()
    print("PASS background engine and permission inheritance, revision session, library ownership and restart")


if __name__ == "__main__":
    main()
