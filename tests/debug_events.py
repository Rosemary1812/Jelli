"""Exercise private trace in an isolated daemon with two controlled ACP agents."""
import json
import tempfile
from pathlib import Path
from local_setup import custom, running
from parallel_tasks import Run


def check_model_and_trace():
    # Earlier clients advertised the same protocol for two incompatible features.
    with tempfile.TemporaryDirectory() as folder:
        with running(Path(folder)) as rpc:
            cfg = custom(rpc("snapshot")["settings"])
            proof = rpc("connect_agent", **cfg)
            rpc("complete_setup", **dict(cfg, name="小满", connection=proof))
            agent = rpc("create_assistant", name="小星", mascot="star", tint="#20d6a5ff",
                        kernel="custom", model="test")
            assert rpc("snapshot", agentId=agent)["settings"]["acp_model"] == "test"
            assert rpc("debug_events", action="read") == {"enabled": False, "events": []}


def check(run):
    def trace(action="read"):
        return run.rpc("debug_events", action=action)

    off = {"enabled": False, "events": []}
    run.connect("custom")
    source = run.rpc("snapshot")["main_agent_id"]
    target = run.rpc("agent_create", name="阿青")["id"]
    assert trace() == off
    assert trace("enable") == {"enabled": True, "events": []}
    tid = run.task("delivery", target_id=target)
    run.wait(lambda s: run.marks("delivery"), "worker started")
    run.release("delivery")
    run.wait(lambda s: any(t["id"] == tid and "DONE_delivery" in t["result"] for t in s["tasks"]), "report")
    incoming = run.rpc("snapshot")["received_files"]
    pr, = [m for m in incoming if m["content"][0]["kind"] == "pull_request"]
    assert (pr["related_task_id"], pr["related_agent_id"]) == (tid, target)
    assert pr["content"][0]["agent_id"] == target
    events = trace()["events"]
    assert "github.com/example/demo" not in json.dumps(events)
    assert "JOB-delivery" not in json.dumps(events)
    assert "交付说明" not in json.dumps(events, ensure_ascii=False)
    calls = [e["status"] for e in events if e["kind"] == "tool" and e["detail"] == "present_files"]
    assert calls == ["started", "completed"], calls
    routes = {(e["from"], e["to"]) for e in events if e["kind"] == "message" and e["taskId"] == tid}
    assert (source, target) in routes and (target, source) in routes, routes
    assert trace("clear") == {"enabled": True, "events": []}
    assert trace("disable") == off
    assert trace() == off


if __name__ == "__main__":
    check_model_and_trace()
    with tempfile.TemporaryDirectory() as directory:
        run = Run(Path(directory))
        try:
            run.start()
            check(run)
        finally:
            run.stop()
            run.log.close()
