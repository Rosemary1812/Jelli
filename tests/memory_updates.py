"""Memory edits and the desktop change feed, using a disposable real daemon."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest

from performance import ROOT, running

DAEMON = ROOT / "target/debug/personal-daemon"


class MemoryUpdates(unittest.TestCase):
    def test_memory_update_wakes_waiters_and_keeps_legacy_reads(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            with running(DAEMON, home) as rpc, ThreadPoolExecutor(1) as pool:
                revision = rpc("memory_read")[0]["revision"]
                full = rpc("snapshot")[0]
                agent, known = full["main_agent_id"], full["sequence"]
                args = dict(desktop=True, agentId=agent, knownSequence=known)
                pending = pool.submit(rpc, "snapshot_wait", knownSequence=known)
                time.sleep(.1)
                self.assertFalse(pending.done())
                rpc("memory_update", revision=revision, content="- new fact")
                self.assertEqual(pending.result(timeout=2)[0], known + 1)
                page = rpc("snapshot", **args)[0]["snapshot"]
                self.assertEqual(page["sequence"], known + 1)
                self.assertEqual(page["memories"], [])
                self.assertEqual(rpc("snapshot")[0]["memories"], rpc("memory_list")[0])
                self.assertEqual(rpc("memory_list")[0][0]["text"], "new fact")
                with self.assertRaises(RuntimeError):
                    rpc("memory_update", revision=revision, content="stale")
                self.assertIsNone(rpc("snapshot", **{**args, "knownSequence": known + 1})[0])
                with sqlite3.connect(home / "personal.sqlite") as db:
                    self.assertEqual(db.execute("SELECT value FROM workspace_sequence").fetchone()[0], known + 1)
                    db.execute("CREATE TRIGGER reject BEFORE UPDATE ON workspace_sequence "
                               "BEGIN SELECT RAISE(ABORT, 'busy'); END")
                with self.assertRaisesRegex(RuntimeError, "busy"):
                    rpc("memory_update", revision=rpc("memory_read")[0]["revision"], content="lost")
                self.assertEqual(rpc("memory_read")[0]["content"], "- new fact")
                self.assertEqual(rpc("snapshot")[0]["sequence"], known + 1)
            with running(DAEMON, home) as rpc:
                self.assertEqual(rpc("snapshot")[0]["memories"][0]["text"], "new fact")
                file = home / "agents" / agent / "MEMORY.md"
                file.write_text("- external")
                self.assertEqual(rpc("memory_read")[0]["content"], "- external")
                self.assertEqual(rpc("snapshot")[0]["memories"][0]["text"], "external")
                file.write_text("x" * 65537)
                page = rpc("snapshot", agentId=agent, desktop=True)[0]["snapshot"]
                self.assertIn("64 KiB", page["error"])
                self.assertEqual(page["memories"], [])


if __name__ == "__main__":
    unittest.main()
