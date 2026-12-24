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
        subprocess.run([nsh, "test", "app/ParallelTasks.test.tsx", "--target", "macos", "--filter", case],
                       env=run.env, cwd=ROOT, check=True, timeout=NATIVE_BUILD_AND_TEST_TIMEOUT)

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
    run.task("approval", worktree=str(run.project))
    run.wait(lambda s: s["approval_session_count"] == 1, "approval pending")
    # Sharing a directory no longer queues tasks. Fill the other two background slots.
    fillers = [run.task(name) for name in ("alpha", "beta")]
    run.wait(lambda s: all(run.marks(name) for name in ("alpha", "beta")), "all slots occupied")
    blocked = run.task("blocked", worktree=str(run.project))
    run.wait(lambda s: s["queued_session_count"] == 1, "sibling queued")
    assert not run.marks("blocked")
    native("approve while a sibling waits")
    run.wait(lambda s: len(run.marks("blocked")) == 1, "queued task started after approval")
    for task_id in fillers:
        run.rpc("task_stop", id=task_id)
    run.wait(lambda s: all(t["status"] == "cancelled" for t in s["tasks"] if t["id"] in fillers),
             "background slots released")
    run.stop()
    run.start()
    run.wait(lambda s: any(t["id"] == blocked and t["status"] == "unknown" for t in s["tasks"]),
             "interrupted task recovered")
    native("inspect the interrupted task")
    assert len(run.marks("blocked")) == 1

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


if __name__ == "__main__":
    (ROOT / ".local").mkdir(exist_ok=True)
    run = Run(Path(tempfile.mkdtemp(prefix="parallel-ui-", dir=ROOT / ".local")))
    print("Evidence:", run.home, flush=True)
    try:
        check(run)
    finally:
        run.stop()
        run.log.close()
