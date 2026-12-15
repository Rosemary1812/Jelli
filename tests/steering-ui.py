"""Native chat integration with an ACP peer that cannot load sessions."""
import os
import subprocess

from steering import Steering
from agent_workspace import DAEMON, ROOT

probe = Steering()
probe.setUp()
try:
    (probe.home / "unsafe").touch()
    (probe.home / "release").touch()
    probe.start("unsafe", "custom")
    probe.rpc("agent_create", name="阿青")
    cli = os.environ.get("NSH_BIN", "nsh")
    subprocess.run([cli, "test", "app/Guidance.test.tsx", "--target", "macos"],
                   cwd=ROOT, check=True, env=dict(os.environ, PERSONAL_HOME=str(probe.home),
                                                  PERSONAL_DAEMON=str(DAEMON)))
    original, stop, resumed = probe.log()
    assert original == ["session/prompt", "A"] and stop == ["session/cancel"]
    assert resumed[1].endswith("改成三天\n只保留室内活动")
finally:
    probe.doCleanups()
