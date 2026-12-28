"""Install a legacy-format workspace in a stopped test daemon's disposable database."""
import os
import json
from pathlib import Path


def write_legacy_workspace(db, state):
    home = Path(db.execute("PRAGMA database_list").fetchone()[2]).parent
    with (home / "daemon.lock").open("r+") as lock, db:
        if os.name == "nt":
            import msvcrt
            # Overlaps the daemon's whole-file LockFileEx range until close.
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        db.execute("BEGIN IMMEDIATE")
        kind, = db.execute("SELECT type FROM sqlite_master WHERE name='agents_workspace'").fetchone()
        if kind == "view":
            sequence, = db.execute("SELECT value FROM workspace_sequence WHERE id=1").fetchone()
            if sequence != state["sequence"]:
                raise RuntimeError("Test daemon modified the workspace before fixture installation")
            db.execute("DROP VIEW agents_workspace")
            for table in ("meta", "sequence", "members", "messages", "tasks", "receipts"):
                db.execute(f"DROP TABLE workspace_{table}")
            db.execute("CREATE TABLE agents_workspace(id INTEGER PRIMARY KEY, body TEXT NOT NULL)")
        # Baseline performance runs can start with the legacy schema already in place.
        db.execute("INSERT OR REPLACE INTO agents_workspace VALUES(1,?)", (json.dumps(state),))
