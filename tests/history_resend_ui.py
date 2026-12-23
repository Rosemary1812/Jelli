"""Resend a persisted failure through the real daemon and a local Codex peer."""
import json
import os
import sqlite3
import subprocess
import sys

from legacy_workspace import write_legacy_workspace
from agent_workspace import until
from recovery import ProtocolFaults, ROOT


def main():
    probe = ProtocolFaults()
    probe.setUp()
    try:
        probe.start("complete")
        agent = probe.rpc("snapshot")["main_agent_id"]
        probe.stop()
        attachment = probe.home / "attachments" / "0-notes.md"
        attachment.parent.mkdir(exist_ok=True)
        attachment.write_text("Fixture notes")
        caption = "请整理这份笔记。"
        with sqlite3.connect(probe.home / "jelli.sqlite") as db:
            data = json.loads(db.execute("SELECT body FROM agents_workspace WHERE id=1").fetchone()[0])
            data["members"][agent]["messages"] = [
                dict(id="partial", role="user", text="已中断的消息", status="interrupted",
                     reply_to="", at="2026-12-20T09:59:00Z"),
                dict(id="history", role="user", text=f"{caption}\n\n- `{attachment}`",
                     status="failed", reply_to="", at="2026-12-20T10:00:00Z"),
                dict(id="later", role="user", text="另一条消息", status="sent",
                     reply_to="", at="2026-12-20T10:01:00Z"),
            ]
            write_legacy_workspace(db, data)
        probe.start("complete")
        empty = attachment.with_name("1-empty.md")
        empty.touch()
        assert not probe.rpc("attachment_preview", text=f"- `{empty}`")["files"][0].get("missing")
        empty.unlink()
        assert probe.rpc("attachment_preview", text=f"- `{empty}`")["files"][0]["missing"]
        cli = os.environ.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))
        subprocess.run([cli, "test", "app/HistoryResend.test.tsx", *sys.argv[1:]],
                       cwd=ROOT, env=dict(os.environ, JELLI_HOME=str(probe.home)), check=True)
        until(lambda: len([m for m in probe.rpc("snapshot")["messages"] if m["role"] == "user"]) == 5 and probe.rpc("snapshot")["main_status"] == "idle", "resend settled", 10)
        partial, original, later, copied, repeated = [m for m in probe.rpc("snapshot")["messages"] if m["role"] == "user"]
        assert partial["status"] == "interrupted"
        assert repeated["id"] != partial["id"] and repeated["text"] == partial["text"]
        assert (original["id"], original["status"], later["id"]) == ("history", "failed", "later")
        assert copied["id"] != original["id"] and copied["status"] == "sent"
        assert copied["text"] == original["text"] == caption
        group, = copied["content"]
        file, = json.loads(group["data"])["files"]
        assert file["path"] == str(attachment)
        prompt = (probe.home / "last-prompt").read_text()
        assert partial["text"] in prompt
        assert "保留这份草稿" not in prompt
    finally:
        probe.doCleanups()


if __name__ == "__main__":
    main()
