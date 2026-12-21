"""Real-daemon desktop protocol tests. Only synthetic data, no engine calls."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest

from legacy_workspace import write_legacy_workspace
from performance import ROOT, running, seed

DAEMON = ROOT / "target/debug/personal-daemon"


def cursor(page):
    return dict(knownSequence=page["snapshot"]["sequence"],
                cursor={field: page[field] for field in ("start", "end", "epoch")})


class DesktopUpdates(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.agent = seed(DAEMON, self.home, 250)
        self.args = dict(agentId=self.agent, desktop=True, includeExchanges=True)

    def test_creation_permission_survives_migration_and_restart(self):
        with sqlite3.connect(self.home / "personal.sqlite") as db:
            data = json.loads(db.execute("SELECT body FROM agents_workspace").fetchone()[0])
            data["default_agent_permission"] = "auto"
            write_legacy_workspace(db, data)
        with running(DAEMON, self.home) as rpc:
            page = rpc("snapshot", **self.args)[0]
            self.assertEqual(page["snapshot"]["default_agent_permission"], "auto")
            rpc("set_default_agent_permission", mode="full")
            updated = rpc("snapshot", **self.args, **cursor(page))[0]["snapshot"]
            self.assertEqual(updated["default_agent_permission"], "full")
            self.assertEqual(updated["permission_mode"], page["snapshot"]["permission_mode"])
        with running(DAEMON, self.home) as rpc:
            self.assertEqual(rpc("snapshot")[0]["default_agent_permission"], "full")

    def test_pages_conditional_updates_and_edits(self):
        with running(DAEMON, self.home) as rpc:
            full = rpc("snapshot", agentId=self.agent)[0]
            page = rpc("snapshot", **self.args)[0]
            self.assertEqual(page["snapshot"]["messages"], full["messages"][-100:])
            self.assertEqual(page["start"], 150)
            anchored = rpc("snapshot", **self.args, anchor="18")[0]
            self.assertEqual(anchored["snapshot"]["messages"][18]["id"], "18")
            previous = rpc("snapshot", **self.args, **cursor(page), older=True)[0]
            self.assertEqual(previous["mode"], "prepend")
            self.assertEqual(previous["snapshot"]["messages"], full["messages"][50:150])
            first = rpc("snapshot", **self.args, **cursor(previous), older=True)[0]
            self.assertEqual(first["snapshot"]["messages"], full["messages"][:50])
            self.assertIsNone(rpc("snapshot", **self.args, **cursor(page))[0])
            rpc("rename_agent", name="Edited")
            renamed = rpc("snapshot", **self.args, **cursor(page))[0]
            self.assertEqual(renamed["mode"], "append")
            self.assertEqual(renamed["snapshot"]["messages"], [])
            self.assertEqual(renamed["snapshot"]["settings"]["name"], "Edited")
            rpc("message_edit", message_id="211", text="edited reply")
            changed = rpc("snapshot", **self.args, **cursor(renamed))[0]
            self.assertEqual(changed["mode"], "replace")
            self.assertEqual(changed["snapshot"]["messages"][61]["text"], "edited reply")
            # Concurrent edits and pagination cannot resurrect stale rows.
            more = rpc("snapshot", **self.args, **cursor(page), older=True)[0]
            self.assertEqual(more["mode"], "replace")
            self.assertEqual(more["snapshot"]["messages"][161]["text"], "edited reply")
        with running(DAEMON, self.home) as rpc:
            reloaded = rpc("snapshot", **self.args, **cursor(changed))[0]
            self.assertEqual(reloaded["mode"], "replace")
            self.assertEqual(reloaded["snapshot"]["messages"][61]["text"], "edited reply")

    def test_history_context_and_hidden_messages(self):
        with sqlite3.connect(self.home / "personal.sqlite") as db:
            data = json.loads(db.execute("SELECT body FROM agents_workspace").fetchone()[0])
            rows = data["members"][self.agent]["messages"]
            rows[1].update(content=[dict(id="file", kind="files", version=1, data="{}")])
            rows[3].update(content=[dict(id="pr", kind="pull_request", version=1,
                                         agent_id=self.agent, data=json.dumps({
                                             "title": "Add feature", "url": "https://github.com/example/demo/pull/5",
                                         }))])
            rows[2].update(reply_to="0")
            rows[-1].update(reply_to="0")
            rows[-2].update(id="routine:hidden")
            write_legacy_workspace(db, data)
        with running(DAEMON, self.home) as rpc:
            page = rpc("snapshot", **self.args)[0]
            self.assertEqual(len(page["snapshot"]["messages"]), 100)
            self.assertEqual(page["start"], 149)
            self.assertEqual([m["id"] for m in page["context"]], ["0", "1", "3"])
            earlier = rpc("thread_page", agentId=self.agent, root="0", before=page["start"], epoch=page["epoch"])[0]
            self.assertEqual([m["id"] for m in earlier["messages"]], ["2"])
            self.assertEqual(page["context"][1]["content"][0]["kind"], "files")
            self.assertEqual(page["context"][2]["content"],
                             rpc("snapshot", agentId=self.agent)[0]["messages"][3]["content"])
            self.assertEqual(page["context"][2]["text"], "")
            probe = rpc("snapshot", probe=True)[0]
            self.assertFalse(probe["messages"])
            self.assertTrue(probe["daemon_protocol"])

    def test_thread_fetches_replies_separately_and_rejects_stale_offsets(self):
        with sqlite3.connect(self.home / "personal.sqlite") as db:
            data = json.loads(db.execute("SELECT body FROM agents_workspace").fetchone()[0])
            rows = data["members"][self.agent]["messages"]
            for row in rows[1:]:
                row.update(reply_to="0")
            rows[10].update(exchange_from="other", exchange_to=self.agent)
            rows[20].update(id="routine:hidden")
            rows[30].update(reply_to="other-root")
            write_legacy_workspace(db, data)
        with running(DAEMON, self.home) as rpc:
            page, _, size = rpc("snapshot", **self.args)
            self.assertEqual([m["id"] for m in page["context"]], ["0", "10"])
            self.assertLess(size, 150_000)
            args = dict(agentId=self.agent, root="0", epoch=page["epoch"])
            older = rpc("thread_page", **args, before=page["start"])[0]
            self.assertEqual(older["start"], 50)
            first = rpc("thread_page", **args, before=older["start"])[0]
            self.assertEqual(first["start"], 0)
            replies = first["messages"] + older["messages"] + page["snapshot"]["messages"]
            self.assertEqual([m["id"] for m in replies], [str(i) for i in range(1, 250) if i not in (10, 20, 30)])
            rpc("message_edit", message_id="24", text="new")
            self.assertIsNone(rpc("thread_page", **args, before=page["start"])[0])

    def test_remote_exchanges_are_reused_only_while_unmodified(self):
        import copy
        with sqlite3.connect(self.home / "personal.sqlite") as db:
            data = json.loads(db.execute("SELECT body FROM agents_workspace").fetchone()[0])
            other = copy.deepcopy(data["members"][self.agent])
            other.update(id="other", session="other-session")
            other["messages"][0].update(exchange_from="other", exchange_to=self.agent)
            data["members"]["other"] = other
            write_legacy_workspace(db, data)
        with running(DAEMON, self.home) as rpc:
            page = rpc("snapshot", **self.args)[0]
            self.assertFalse(page["reuse_exchanges"])
            self.assertEqual(page["snapshot"]["messages"][-1]["id"], "exchange:other:0")
            rpc("rename_agent", name="Changed")
            renamed = rpc("snapshot", **self.args, **cursor(page))[0]
            self.assertTrue(renamed["reuse_exchanges"])
            self.assertEqual(renamed["snapshot"]["messages"], [])
            older = rpc("snapshot", **self.args, **cursor(renamed), older=True)[0]
            self.assertTrue(older["reuse_exchanges"])
            self.assertEqual(len(older["snapshot"]["messages"]), 100)
            rpc("message_edit", agentId="other", message_id="0", text="corrected")
            changed = rpc("snapshot", **self.args, **cursor(older))[0]
            self.assertFalse(changed["reuse_exchanges"])
            self.assertEqual(changed["local_count"], 0)
            self.assertEqual([m["text"] for m in changed["snapshot"]["messages"]], ["corrected"])
            self.assertEqual(rpc("snapshot", **self.args, **cursor(renamed))[0]["snapshot"]["messages"],
                             changed["snapshot"]["messages"])
            rpc("message_edit", agentId="other", message_id="1", text="unrelated")
            newer = rpc("snapshot", **self.args, **cursor(changed))[0]
            self.assertTrue(newer["reuse_exchanges"])
            self.assertFalse(newer["snapshot"]["messages"])
            self.assertEqual(rpc("snapshot", **self.args)[0]["snapshot"]["messages"][-1]["text"], "corrected")

    def test_grouped_exchanges_do_not_crowd_out_the_conversation(self):
        with sqlite3.connect(self.home / "personal.sqlite") as db:
            data = json.loads(db.execute("SELECT body FROM agents_workspace").fetchone()[0])
            rows = data["members"][self.agent]["messages"]
            for row in rows[-100:]:
                row.update(exchange_from="other", exchange_to=self.agent)
            rows[-101].update(role="agent", agent_prose=True, related_agent_id="other")
            write_legacy_workspace(db, data)
        with running(DAEMON, self.home) as rpc:
            page = rpc("snapshot", **self.args)[0]
            self.assertEqual(page["start"], 49)
            messages = page["snapshot"]["messages"]
            self.assertEqual(sum(not m.get("exchange_from") for m in messages), 100)
            self.assertEqual([m["id"] for m in messages], [str(i) for i in range(49, 250)])

    def test_retry_reads_one_durable_receipt_without_waking_other_windows(self):
        args = dict(agentId=self.agent, name="First", request_id="範例\x00key")
        key = f"false:{self.agent}:{args['request_id']}"
        with running(DAEMON, self.home) as rpc:
            with ThreadPoolExecutor(4) as pool:
                before = rpc("snapshot", **self.args)[0]["snapshot"]["sequence"]
                self.assertTrue(all(pool.map(lambda _: rpc("rename_agent", **args)[0], range(8))))
                after = rpc("snapshot", **self.args)[0]["snapshot"]["sequence"]
                self.assertEqual(after, before + 1)
            with sqlite3.connect(self.home / "personal.sqlite") as db:
                saved = json.loads(db.execute("SELECT body FROM agents_workspace").fetchone()[0])
                self.assertEqual(saved["receipts"][key]["input"], args)
                db.execute("CREATE TRIGGER fail_insert BEFORE INSERT ON workspace_receipts "
                           "BEGIN SELECT RAISE(ABORT,'refused'); END")
                with self.assertRaisesRegex(RuntimeError, "refused"):
                    rpc("rename_agent", agentId=self.agent, name="Should roll back", request_id="retry")
                self.assertIsNone(rpc("snapshot", **self.args, knownSequence=after)[0])
                db.execute("DROP TRIGGER fail_insert")
            rpc("rename_agent", agentId=self.agent, name="Second", request_id="retry")
        with running(DAEMON, self.home) as rpc:
            before = rpc("snapshot", **self.args)[0]["snapshot"]["sequence"]
            self.assertTrue(rpc("rename_agent", **args)[0])
            with self.assertRaisesRegex(RuntimeError, "请求编号"):
                rpc("rename_agent", **dict(args, name="Different"))
            page = rpc("snapshot", **self.args)[0]
            self.assertEqual(page["snapshot"]["settings"]["name"], "Second")
            self.assertEqual(page["snapshot"]["sequence"], before)

    def test_empty_card_events_do_not_hide_the_actual_conversation(self):
        with sqlite3.connect(self.home / "personal.sqlite") as db:
            data = json.loads(db.execute("SELECT body FROM agents_workspace").fetchone()[0])
            for row in data["members"][self.agent]["messages"][-100:]:
                row.update(text="", related_task_id="same-task")
            write_legacy_workspace(db, data)
        with running(DAEMON, self.home) as rpc:
            page = rpc("snapshot", **self.args)[0]
            self.assertEqual(page["start"], 50)
            self.assertEqual(sum(bool(m["text"]) for m in page["snapshot"]["messages"]), 100)

    def test_wait_releases_lock_and_catches_already_committed_edits(self):
        with running(DAEMON, self.home) as rpc, ThreadPoolExecutor(2) as pool:
            known = rpc("snapshot", **self.args)[0]["snapshot"]["sequence"]
            pending = pool.submit(rpc, "snapshot_wait", knownSequence=known)
            time.sleep(.1)
            self.assertFalse(pending.done())
            rpc("rename_agent", name="Wake")
            self.assertEqual(pending.result(timeout=2)[0], known + 1)
            self.assertEqual(rpc("snapshot_wait", knownSequence=known)[0], known + 1)


if __name__ == "__main__":
    unittest.main()
