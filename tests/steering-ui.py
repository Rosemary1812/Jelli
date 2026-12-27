"""Native steering and queue integration with controlled ACP and Codex peers."""
import os
import subprocess

from steering import Steering
from agent_workspace import DAEMON, ROOT, until

probe = Steering()
probe.setUp()
try:
    (probe.home / "unsafe").touch()
    (probe.home / "release").touch()
    probe.start("unsafe", "custom")
    probe.rpc("agent_create", name="阿青")
    cli = os.environ.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))
    subprocess.run([ROOT / "scripts/nsh-isolated", cli, "test", "app/Guidance.test.tsx", "--target", "macos"],
                   cwd=ROOT, check=True, env=dict(os.environ, JELLI_HOME=str(probe.home),
                                                  JELLI_DAEMON=str(DAEMON)))
    original, stop, resumed = probe.log()
    assert original == ["session/prompt", "A"] and stop == ["session/cancel"]
    assert resumed[1].endswith("改成三天\n只保留室内活动")
finally:
    probe.doCleanups()

probe = Steering()
probe.setUp()
try:
    probe.start("midstream")
    subprocess.run([ROOT / "scripts/nsh-isolated", cli, "test", "app/SendMode.test.tsx", "--target", "macos"],
                   cwd=ROOT, check=True, env=dict(os.environ, JELLI_HOME=str(probe.home),
                                                  JELLI_DAEMON=str(DAEMON)))
    until(lambda: len(probe.log()) >= 3, "queued turn started", 5)
    assert probe.log() == [["turn/start", "A"], ["turn/steer", "C"], ["turn/start", "B"]], probe.log()
finally:
    probe.doCleanups()

probe = Steering()
probe.setUp()
try:
    probe.start("normal")
    subprocess.run([ROOT / "scripts/nsh-isolated", cli, "test", "app/SendMotion.test.tsx", "--target", "macos"],
                   cwd=ROOT, check=True, env=dict(os.environ, JELLI_HOME=str(probe.home),
                                                  JELLI_DAEMON=str(DAEMON)))
    until(lambda: len(probe.log()) >= 4, "three consecutive messages", 5)
    assert [entry[1] for entry in probe.log()] == ["A", "周末去海边\n帮我查一下天气", "还有潮汐", "谢谢"], probe.log()
finally:
    probe.doCleanups()
