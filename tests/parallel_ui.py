"""Run the parallel task UI checks on macOS with the daemon and a controlled ACP peer."""
import os
from pathlib import Path
import subprocess
import tempfile

from parallel_tasks import ROOT, Run


NATIVE_BUILD_AND_TEST_TIMEOUT = 15 * 60


def check(run):
    nsh = os.environ.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))

    def native(case):
        subprocess.run([ROOT / "scripts/nsh-isolated", nsh, "test", "app/ParallelTasks.test.tsx", "--target", "macos", "--filter", case],
                       env=run.env, cwd=ROOT, check=True, timeout=NATIVE_BUILD_AND_TEST_TIMEOUT)

    # Exercise a configured limit here. The daemon defaults to unlimited.
    run.env["JELLI_MAX_BACKGROUND_TASKS"] = "3"
    run.start()
    run.connect("custom")
    run.rpc("agent_create", name="阿青", duty="核验")
    run.rpc("chat", id="intro", text="你好")
    run.wait(lambda s: any(m["text"] == "收到。" for m in s["messages"]), "reply for the thread test")
    first, second = run.task("first"), run.task("second")
    run.wait(lambda s: s["running_session_count"] == 2, "both tasks running")
    third = run.task("third")
    run.wait(lambda s: s["running_session_count"] == 3, "three tasks running")
    native("rotate one title")
    # Capacity can still queue a task; sharing a directory alone cannot.
    fourth = run.task("fourth")
    run.wait(lambda s: s["running_session_count"] == 3 and
             any(t["id"] == fourth and t["status"] == "queued" for t in s["tasks"]), "fourth task waits for capacity")
    assert not run.marks("fourth")
    run.rpc("task_stop", id=fourth)
    run.wait(lambda s: any(t["id"] == fourth and t["status"] == "cancelled" for t in s["tasks"]), "queued fourth task cancelled")
    run.rpc("task_stop", id=third)
    run.wait(lambda s: s["running_session_count"] == 2, "third stopped")
    run.rpc("task_continue", id=first, goal="JOB-amended")
    run.release("first")
    run.wait(lambda s: run.marks("amended"), "supplement started")
    native("stop siblings independently")
    view = run.rpc("snapshot")
    tasks = {t["id"]: t for t in view["tasks"]}
    assert tasks[first]["status"] == tasks[second]["status"] == "cancelled"
    assert tasks[first]["revision"] == 2 and tasks[second]["revision"] == 1
    assert run.marks("amended")[0]["session"] == run.marks("first")[0]["session"]
    approval = run.task("approval", worktree=str(run.project))
    def pending_approval(s):
        return any(a["status"] == "pending" and a["task_id"] == approval for a in s["approvals"])
    run.wait(pending_approval, "approval pending")
    shared = run.task("shared", worktree=str(run.project))
    run.wait(lambda s: pending_approval(s) and bool(run.marks("shared")) and
             any(t["id"] == shared and t["status"] == "running" for t in s["tasks"]),
             "same-directory sibling running during approval")
    waiting, running = (run.marks(k)[0] for k in ("approval", "shared"))
    assert waiting["session"] != running["session"]
    assert Path(waiting["cwd"]).resolve() == Path(running["cwd"]).resolve() == run.project.resolve()
    native("approve while a sibling runs")
    run.wait(lambda s: not pending_approval(s) and
             any(t["id"] == shared and t["status"] == "running" for t in s["tasks"]),
             "approval resolved with sibling still running")
    assert len(run.marks("shared")) == 1
    run.stop()
    run.start()
    run.wait(lambda s: any(t["id"] == shared and t["status"] == "unknown" for t in s["tasks"]),
             "interrupted task recovered")
    native("inspect the interrupted task")
    assert len(run.marks("shared")) == 1

    parent = run.task("parent")
    native("stop a parent")
    view = run.rpc("snapshot")
    child = next(t for t in view["tasks"] if t["parent_id"] == parent)
    assert child["status"] == "running"
    run.release("child")
    run.wait(lambda s: any(t["id"] == child["id"] and t["result"] == "DONE_child" for t in s["tasks"]),
             "child completed after parent cancellation")
    run.stop()
    run.start()
    restored = run.rpc("snapshot")
    assert next(t["status"] for t in restored["tasks"] if t["id"] == parent) == "cancelled"
    assert len(run.marks("parent")) == len(run.marks("child")) == 1
    assert not run.marks("fourth")
    print("PASS isolated native parallel task UI, capacity, approval, sibling independence and restart")


if __name__ == "__main__":
    (ROOT / ".local").mkdir(exist_ok=True)
    run = Run(Path(tempfile.mkdtemp(prefix="parallel-ui-", dir=ROOT / ".local")))
    print("Evidence:", run.home, flush=True)
    try:
        check(run)
    finally:
        run.stop()
        run.log.close()
