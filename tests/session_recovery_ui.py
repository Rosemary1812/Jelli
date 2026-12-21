"""Run the native recovery path against an isolated daemon with a locked Codex peer."""
import os
import subprocess

from recovery import BINARY, ROOT, ProtocolFaults


def main():
    fixture = ProtocolFaults()
    fixture.setUp()
    try:
        before = fixture.blocked_thread()
        env = dict(os.environ, PERSONAL_HOME=str(fixture.home), PERSONAL_DAEMON=str(BINARY))
        subprocess.run([env["NSH_BIN"], "test", "app/SessionRecovery.test.tsx", "--target", "macos"],
                       cwd=ROOT, env=env, check=True)
        after = fixture.rpc("snapshot")
        assert after["pi_session"] != before["pi_session"]
        assert after["messages"] == before["messages"]
        assert (fixture.home / "resumed").exists()
    finally:
        fixture.doCleanups()


if __name__ == "__main__":
    main()
