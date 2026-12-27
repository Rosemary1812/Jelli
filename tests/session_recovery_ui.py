"""Run the native recovery path against an isolated daemon with a locked Codex peer."""
import os
import subprocess

from agent_workspace import until
from recovery import BINARY, ROOT, ProtocolFaults


def check(case):
    fixture = ProtocolFaults()
    fixture.setUp()
    try:
        before = fixture.blocked_thread()
        if case == "automatic recovery":
            fixture.mode.write_text("complete")
        if case == "cancelled waiting":
            fixture.rpc("create_assistant", name="Other", mascot="ray", tint="#36b5ffff")
        env = dict(os.environ, JELLI_HOME=str(fixture.home), JELLI_DAEMON=str(BINARY))
        cli = env.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))
        command = [ROOT / "scripts/nsh-isolated", cli, "test", "app/SessionRecovery.test.tsx",
                   "--target", "macos", "--filter", case]
        with subprocess.Popen(command, cwd=ROOT, env=env) as process:
            if case == "cancelled waiting":
                # The manual retry opens a locked peer. Only the following probe can succeed.
                until(lambda: (fixture.home / "resumed").exists() or process.poll() is not None,
                      "retry original message", 30)
                fixture.mode.write_text("complete")
            if process.wait():
                raise subprocess.CalledProcessError(process.returncode, command)
        after = fixture.rpc("snapshot")
        assert (after["pi_session"] == before["pi_session"]) == (case != "only a failed reconnect")
        assert after["main_status"] == "idle"
        assert len(fixture.calls("turn/start")) == 1
        assert after["messages"] == before["messages"]
        assert (fixture.home / "resumed").exists()
        if case == "cancelled waiting":
            # Four attempts on each failed send, then one automatic probe.
            assert fixture.calls("thread/resume") == [["fixture-thread", None]] * 9
    finally:
        fixture.doCleanups()


if __name__ == "__main__":
    check("automatic recovery")
    check("only a failed reconnect")
    check("cancelled waiting")
