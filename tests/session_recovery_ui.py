"""Run the native recovery path against an isolated daemon with a locked Codex peer."""
import os
import subprocess

from recovery import BINARY, ROOT, ProtocolFaults


def check(automatic):
    fixture = ProtocolFaults()
    fixture.setUp()
    try:
        before = fixture.blocked_thread()
        if automatic:
            fixture.mode.write_text("complete")
        case = "automatic recovery" if automatic else "only a failed reconnect"
        env = dict(os.environ, JELLI_HOME=str(fixture.home), JELLI_DAEMON=str(BINARY))
        cli = env.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))
        subprocess.run([ROOT / "scripts/nsh-isolated", cli, "test", "app/SessionRecovery.test.tsx", "--target", "macos", "--filter", case],
                       cwd=ROOT, env=env, check=True)
        after = fixture.rpc("snapshot")
        assert (after["pi_session"] == before["pi_session"]) == automatic
        assert after["main_status"] == "idle"
        assert len(fixture.calls("turn/start")) == 1
        assert after["messages"] == before["messages"]
        assert (fixture.home / "resumed").exists()
    finally:
        fixture.doCleanups()


if __name__ == "__main__":
    check(True)
    check(False)
