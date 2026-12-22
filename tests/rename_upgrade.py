"""Use an isolated HOME. Optionally pass the previous release's personal-daemon."""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from agent_workspace import DAEMON, ROOT, until


@contextmanager
def daemon(exe, env, root):
    endpoint = root / "endpoint.json"
    endpoint.unlink(missing_ok=True)
    proc = subprocess.Popen([exe], env=env)
    try:
        until(lambda: endpoint.exists(), "daemon startup", 15)

        def rpc(method, **data):
            return json.loads(subprocess.check_output(
                [exe, "rpc", method, json.dumps(data)], env=env))

        yield rpc
    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=10)


def stopped(root):
    with (root / "daemon.lock").open("rb") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
        return True


def check(home, old):
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("PERSONAL_", "TIDEPOOL_", "JELLI_"))}
    env["HOME"] = str(home)
    support = home / "Library/Application Support"
    legacy = support / "PersonalNSH"
    current = support / "Jelli"
    seed = {**env, "PERSONAL_HOME": str(legacy)}
    db = legacy / "personal.sqlite"
    if not old:
        legacy.mkdir(parents=True)
        db.touch()
    subprocess.check_call([old or DAEMON, "use-codex-login"], env=seed)
    with daemon(old or DAEMON, seed, legacy) as rpc:
        original = rpc("snapshot")["main_agent_id"]
        memory = rpc("memory_read")
        rpc("memory_update", revision=memory["revision"], content="fixture memory")
    if old:
        with daemon(old, seed, legacy) as rpc:
            previous = rpc("snapshot")
            subprocess.check_call([DAEMON, "ensure"], env=env, timeout=20)
            try:
                upgraded = rpc("snapshot")
                assert upgraded["main_agent_id"] == original
                assert upgraded["daemon_protocol"] > previous["daemon_protocol"]
            finally:
                rpc("daemon_exit")
                until(lambda: stopped(legacy), "upgraded daemon exit", 10)
    inode = db.stat().st_ino
    profile = legacy / "agents" / original / "PROFILE.md"
    profile.write_text("<!-- tidepool-name:start -->\nold\n<!-- tidepool-name:end -->\ncustom prose\n")
    current.mkdir()
    with daemon(DAEMON, env, legacy) as rpc:
        config = json.loads((legacy / "pi-profile/models.json").read_text())
        assert str(DAEMON) in config["providers"]["openai-codex"]["apiKey"]
        state = rpc("snapshot")
        assert state["main_agent_id"] == original
        assert "fixture memory" in rpc("memory_read")["content"]
        assert "custom prose" in rpc("context")["agent_documents"]["profile"]
        for script in ("personal", "dev"):
            data = subprocess.check_output([ROOT / "scripts" / script, "rpc", "snapshot"], env=seed)
            assert json.loads(data)["main_agent_id"] == original
        for script in ("tidepool", "jelli"):
            data = subprocess.check_output([ROOT / "scripts" / script, "mcp-config"], env=env)
            assert "jelli" in json.loads(data)["mcpServers"]
    assert db.stat().st_ino == inode
    assert not (legacy / "jelli.sqlite").exists() and not (current / "jelli.sqlite").exists()
    with daemon(DAEMON, {**seed, "JELLI_HOME": str(current)}, current) as rpc:
        assert rpc("snapshot")["main_agent_id"] != original
    assert (current / "jelli.sqlite").exists()
    with daemon(DAEMON, env, current) as rpc:
        assert rpc("snapshot")["main_agent_id"] != original
    with daemon(DAEMON, seed, legacy) as rpc:
        assert rpc("snapshot")["main_agent_id"] == original


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        check(Path(folder), Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None)
    print("PASS Jelli upgrade, workspace precedence, restart and legacy commands")
