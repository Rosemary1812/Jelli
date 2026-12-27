"""Run the native recovery path against an isolated daemon with a locked Codex peer."""
import os
import subprocess

from recovery import BINARY, ROOT, ProtocolFaults


def main():
    fixture = ProtocolFaults()
    fixture.setUp()
    try:
        before = fixture.blocked_thread()
        env = dict(os.environ, JELLI_HOME=str(fixture.home), JELLI_DAEMON=str(BINARY))
        cli = env.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))
        subprocess.run([ROOT / "scripts/nsh-isolated", cli, "test", "app/SessionRecovery.test.tsx", "--target", "macos"],
                       cwd=ROOT, env=env, check=True)
        after = fixture.rpc("snapshot")
        assert after["pi_session"] != before["pi_session"]
        assert after["messages"] == before["messages"]
        assert (fixture.home / "resumed").exists()
    finally:
        fixture.doCleanups()


if __name__ == "__main__":
    main()
