"""Regression checks for desktop entry points. No window is created here."""
import ast
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
GUARD = ROOT / 'scripts/nsh-isolated'


def bypasses(path, text):
    # Match command arrays even when built on several lines or submitted
    # through an executor. Keep this check independent of a script's name.
    if path.suffix == '.py':
        for node in ast.walk(ast.parse(text)):
            if not isinstance(node, (ast.List, ast.Tuple)) or len(node.elts) < 2:
                continue
            first, action = node.elts[:2]
            if isinstance(action, ast.Constant) and action.value in ('test', 'run'):
                if (isinstance(first, ast.Name) and first.id in ('nsh', 'cli')) or \
                        re.search(r'NSH_BIN|\bnsh\b', ast.unparse(first)):
                    yield node.lineno
    else:
        for number, line in enumerate(text.replace('\\\n', ' ').splitlines(), 1):
            if 'nsh-isolated' in line or line.strip().startswith('#'):
                continue
            if re.search(r'(?:\bnsh|\$cli|\$NSH_BIN|\$\{NSH_BIN[^}]*\})["\x27]?\s+(?:test|run)\b', line):
                # The last branch of scripts/dev is the manual developer launch.
                if path == ROOT / 'scripts/dev' and line.strip() == 'exec "$cli" run app/App.tsx --target macos "$@" ;;':
                    continue
                yield number


class DesktopIsolation(unittest.TestCase):
    def test_launch_policy(self):
        with tempfile.TemporaryDirectory() as temp:
            fake = Path(temp) / 'fake nsh'
            fake.write_text('#!/usr/bin/env python3\nimport json,os,sys\n'
                            'print(json.dumps([os.environ["JELLI_AUTOMATION"], *sys.argv[1:]]))\n')
            fake.chmod(0o700)
            env = dict(os.environ, NSH_BIN=str(fake))
            for command in ([GUARD, fake, 'test', 'app/ParallelTasks.test.tsx', '--target', 'macos'],
                            [GUARD, fake, 'run', 'app/App.tsx', '--headless'],
                            [ROOT / 'scripts/dev', 'harness', '--preview', '会话'],
                            [ROOT / 'scripts/dev', 'ui-test', '--target=macos']):
                result = subprocess.check_output(command, cwd=ROOT, env=env, text=True)
                args = json.loads(result)
                self.assertEqual(args[0], '1')
                self.assertEqual(args[2], '--headless')
                self.assertEqual(args.count('--headless'), 1)
            for flag in ('--foreground', '--attach', '--attach=8790', '--display=1', '--port', '--', '--headless=false'):
                result = subprocess.run([GUARD, fake, 'test', flag], capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(result.stdout)

    def test_no_direct_launches(self):
        self.assertTrue(list(bypasses(Path('x.py'), 'cmd = [cli,\n "test", "app/test.tsx"]')))
        self.assertTrue(list(bypasses(Path('x.sh'), '"$NSH_BIN" test app/App.test.tsx')))
        paths = subprocess.check_output(['git', 'ls-files', '-z', 'scripts', 'tests', '.agents', '.github/workflows'],
                                        cwd=ROOT).decode().split('\0')
        for name in filter(None, paths):
            path = ROOT / name
            if path.suffix not in ('', '.sh', '.py', '.yml', '.yaml') or path == Path(__file__).resolve():
                continue
            self.assertEqual(list(bypasses(path, path.read_text())), [], name)


if __name__ == '__main__':
    unittest.main()
