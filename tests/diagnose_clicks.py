import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


COMMAND = Path(__file__).resolve().parents[1] / "scripts/diagnose-clicks"


def event(stage, detail, ms=0, rpc=0, pid=42, at=1700000000000):
    return dict(at=at, pid=pid, stage=stage, detail=detail, ms=ms, rpc=rpc)


class DiagnoseClicks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.env = dict(os.environ, HOME=tmp.name, JELLI_HOME=tmp.name, TZ="UTC")
        self.env.pop("PERSONAL_HOME", None)

    def write(self, *events, previous=False, workspace=None):
        folder = (workspace or self.home) / "diagnostics"
        folder.mkdir(parents=True, exist_ok=True)
        file = folder / ("interaction.previous.jsonl" if previous else "interaction.jsonl")
        file.write_text("".join(json.dumps(row) + "\n" for row in events))
        return file

    def read(self, *args):
        return subprocess.check_output([COMMAND, *args], env=self.env, text=True, stderr=subprocess.STDOUT)

    def test_rotation_overlap_and_restart(self):
        self.write(event("launch", "desktop"), event("sent", "chat", 10, 1), previous=True)
        self.write(event("received", "chat", 620, 1), event("daemon", "chat", 450, 1),
                   event("done", "chat", 640, 1), event("sent", "approval", 9, 2),
                   event("launch", "desktop"), event("done", "approval", 15, 2))
        result = self.read()
        self.assertIn("waiting for response 610ms", result)
        self.assertIn("daemon chat 450ms", result)
        self.assertIn("processing response 20ms", result)
        self.assertIn("2 client starts", result)
        self.assertIn("RPCs without a recorded end in the matching history: 1", result)
        self.assertIn("Last milestone:", result)

    def test_limit_pid_and_time(self):
        self.write(*[event("press", "send", pid=5)] * 61,
                   event("mainStall", "probe", 1001), event("mainRecovered", "probe", 1800, at=1700000001000))
        self.assertEqual(self.read().count("press send"), 58)
        result = self.read("--pid", "42", "--since", "2023-11-14T22:13:20Z", "--until", "1700000000999")
        self.assertIn("mainStall", result)
        self.assertNotIn("mainRecovered", result)
        self.assertNotIn("PID 5", result)

    def test_reject_unknown_data_and_partial_writes(self):
        file = self.write(event("error", "SECRET", 1, 1), event("press", ["SECRET"]),
                          event("SECRET", "send"), event("press", "send", ms="SECRET"),
                          event("press", "send", pid=True), dict(event("press", "stop"), payload="SECRET"),
                          event("monitor", "ready"))
        with file.open("ab") as f:
            f.write(b'{"SECRET":')
        result = self.read()
        self.assertIn("1 matching events", result)
        self.assertNotIn("SECRET", result)
        self.assertIn("Skipped 7", result)
        (file.parent / "interaction.disabled").touch()
        self.assertNotIn("monitor", self.read())

    def test_workspace_precedence(self):
        support = self.home / "Library/Application Support"
        legacy, current = support / "PersonalNSH", support / "Jelli"
        self.write(event("press", "send"), workspace=current)
        self.write(event("press", "stop"), workspace=legacy)
        (legacy / "personal.sqlite").touch()
        self.env.pop("JELLI_HOME")
        self.assertIn("press stop", self.read())
        (current / "jelli.sqlite").touch()
        self.assertIn("press send", self.read())
        self.env["PERSONAL_HOME"] = str(legacy)
        self.assertIn("press stop", self.read())
        self.env["JELLI_HOME"] = str(current)
        self.assertIn("press send", self.read())
        self.assertIn("press stop", self.read("--workspace", str(legacy)))


if __name__ == "__main__":
    unittest.main()
