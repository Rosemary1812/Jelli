"""Exercise private trace in an isolated daemon with two controlled ACP agents."""
import json
import tempfile
from pathlib import Path
from parallel_tasks import Run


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
    run.wait(lambda s: any("事项报告" in m["text"] for m in s["messages"]), "report")
    events = trace()["events"]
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
    with tempfile.TemporaryDirectory() as directory:
        run = Run(Path(directory))
        try:
            run.start()
            check(run)
        finally:
            run.stop()
            run.log.close()
