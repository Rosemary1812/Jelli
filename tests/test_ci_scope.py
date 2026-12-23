"""Test the workflow's two-parent diff, including paths absent from the final tree."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from ci_scope import scope


class ScopeTest(unittest.TestCase):
    def git(self, *args):
        return subprocess.check_output(["git", *args], text=True).strip()

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(temp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "CI")
        self.git("config", "user.email", "ci@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        Path("app").mkdir()
        Path("app/App.tsx").touch()
        Path("Cargo.toml").touch()
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.base = self.git("rev-parse", "HEAD")
        self.git("checkout", "-qb", "topic")

    def merge(self):
        self.git("add", ".")
        self.git("commit", "-qm", "change")
        head = self.git("rev-parse", "HEAD")
        self.git("checkout", "-q", self.base)
        self.git("merge", "-q", "--no-ff", "--no-edit", head)
        return head

    def test_ui(self):
        Path("app/App.tsx").write_text("edit")
        Path("app/file with\nnewline.ts").touch()
        Path("README.md").touch()
        head = self.merge()
        self.assertEqual(scope(self.base, head), "frontend")
        self.assertEqual(scope(None, None), "full")
        self.assertEqual(scope(head, self.base), "full")

    def test_docs(self):
        Path("README.zh-CN.md").touch()
        self.assertEqual(scope(self.base, self.merge()), "docs")

    def test_mixed(self):
        Path("app/App.tsx").write_text("edit")
        Path("app/native").mkdir()
        Path("app/native/new.ts").touch()
        self.assertEqual(scope(self.base, self.merge()), "full")

    def test_rename_out_of_backend(self):
        Path("Cargo.toml").rename("app/new.ts")
        self.assertEqual(scope(self.base, self.merge()), "full")

    def test_smoke(self):
        Path("app/VerifyLive.test.tsx").touch()
        self.assertEqual(scope(self.base, self.merge()), "full")


if __name__ == "__main__":
    unittest.main()
