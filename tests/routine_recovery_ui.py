"""Run the routine switch and reconnect controls against a real, temporarily stopped daemon."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import subprocess
import tempfile

from agent_workspace import DAEMON, ROOT, connect_assistant, until
from local_setup import custom, running


NATIVE_BUILD_AND_TEST_TIMEOUT = 15 * 60


def test():
    cli = os.environ.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))
    with tempfile.TemporaryDirectory() as folder, running(Path(folder)) as rpc:
        connect_assistant(rpc, custom(rpc("snapshot")["settings"]), "例行验收")
        plan = rpc("routine_create", title="每周提醒", prompt="检查日程", frequency="weekly",
                   weekdays=[1], time="08:35", timezone="Asia/Shanghai")
        env = {**os.environ, "JELLI_HOME": folder, "JELLI_DAEMON": str(DAEMON)}
        with ThreadPoolExecutor(max_workers=1) as pool:
            ui = pool.submit(subprocess.run, [ROOT / "scripts/nsh-isolated", cli, "test", "app/RoutineRecovery.test.tsx", "--target", "macos"],
                             cwd=ROOT, env=env, check=True, timeout=NATIVE_BUILD_AND_TEST_TIMEOUT)
            try:
                until(lambda: ui.done() or not rpc("routine_list")[0]["enabled"],
                      "native switch to pause", NATIVE_BUILD_AND_TEST_TIMEOUT)
                if not ui.done():
                    rpc("daemon_exit")
                ui.result()
                restored, = rpc("routine_list")
                assert restored["id"] == plan["id"] and restored["enabled"]
            finally:
                subprocess.run([str(DAEMON), "rpc", "daemon_exit", "{}"], env=env,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print("PASS native reconnect restarts the daemon and the routine switch can retry")


if __name__ == "__main__":
    test()
