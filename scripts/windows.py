"""Build, test or run the Windows NSH client from a checkout (Python 3.11+)."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
NSH = ROOT / 'toolchain/nsh'
REV = 'b799cb02bf7b01ffec81b2d2df6b42fee56f9b74'
CLI = NSH / 'target/debug/nsh.exe'
DAEMON = ROOT / 'target/debug/jelli-daemon.exe'
GUARD = ROOT / 'scripts/nsh-isolated'


def run(*args, **options):
    subprocess.run(args, cwd=ROOT, check=True, **options)


def prepare():
    if not NSH.exists():
        run('git', 'clone', '--filter=blob:none', '--no-checkout',
            'https://github.com/longbridge/nsh.git', NSH)
        run('git', '-C', NSH, 'checkout', '--detach', REV)
    actual = subprocess.check_output(['git', '-C', NSH, 'rev-parse', 'HEAD'], text=True).strip()
    if actual != REV:
        sys.exit(f'Expected NSH {REV} in {NSH}, found {actual}. Check your changes before switching.')
    run('cargo', 'build', '--locked', '--manifest-path', NSH / 'Cargo.toml',
        '-p', 'nsh-cli', '--target-dir', NSH / 'target')


def package():
    run('cargo', 'build', '--release', '--locked', '-p', 'jelli')
    out = ROOT / 'build/windows'
    out.mkdir(parents=True, exist_ok=True)
    # NSH creates an archive before the coordinator is present. Stage it out
    # of the way and publish only the complete portable archive.
    with tempfile.TemporaryDirectory(dir=out) as staging:
        run(CLI, 'package', 'app/App.tsx', '--target', 'windows', '--out', staging)
        app = Path(staging) / 'Jelli'
        shutil.copy2(ROOT / 'target/release/jelli-daemon.exe', app)
        extensions = app / 'resources/extensions'
        extensions.mkdir(parents=True, exist_ok=True)
        for name in ('coordinator.mjs', 'tools.json', 'channel-tools.json'):
            shutil.copy2(ROOT / 'extensions' / name, extensions)
        for path in ('Jelli.exe', 'nsh/app.json', 'nsh/bundle.nshc', 'nsh/capabilities.json'):
            if not (app / path).is_file():
                raise FileNotFoundError(app / path)
        # Check the staged, redistributable daemon before publishing a zip.
        run(sys.executable, 'tests/windows_runtime.py',
            env=dict(os.environ, TEST_DAEMON=str(app / 'jelli-daemon.exe'),
                     JELLI_EXTENSION=str(extensions / 'coordinator.mjs')))
        archive = Path(shutil.make_archive(str(Path(staging) / 'portable'), 'zip', staging, 'Jelli'))
        with zipfile.ZipFile(archive) as check:
            if bad := check.testzip():
                raise RuntimeError(f'Corrupt entry {bad}')
        archive.replace(out / 'Jelli-Windows.zip')
    print(out / 'Jelli-Windows.zip')


def desktop_test(live):
    # Never use a developer's JELLI_HOME. The native module must start our daemon.
    temp = ROOT / '.local'
    temp.mkdir(exist_ok=True)
    sys.path.insert(0, str(ROOT / 'tests'))
    from windows_runtime import isolated_home, stopped, until
    with isolated_home(temp) as tmp:
        env = dict(os.environ, JELLI_HOME=str(tmp))
        if not live:
            # Discovery only. Do not connect or send any messages in CI.
            env['JELLI_CODEX'] = sys.executable
        cases = ['WindowsLive', 'WindowsReopen'] if live else ['Windows']
        for name in cases:
            try:
                run(sys.executable, GUARD, CLI, 'test', f'app/{name}.test.tsx', '--target', 'windows', env=env)
            finally:
                if (tmp / 'endpoint.json').is_file() and not stopped(tmp):
                    run(DAEMON, 'rpc', 'daemon_exit', env=env, stdout=subprocess.DEVNULL)
                    until(lambda: stopped(tmp), 'daemon shutdown', 10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', nargs='?', default='run',
                        choices=['prepare', 'run', 'check', 'test', 'ui-test', 'live-test', 'package', 'stop'])
    action = parser.parse_args().action
    if sys.platform != 'win32':
        sys.exit('Run this script on native Windows.')
    os.environ.update(RUSTUP_TOOLCHAIN='stable', PYTHONUTF8='1')
    os.environ.setdefault('CARGO_PROFILE_DEV_DEBUG', '0')
    os.environ.setdefault('JELLI_HOME', os.getenv('PERSONAL_HOME') or str(ROOT / '.local/workspace-data'))
    os.environ.update(JELLI_DAEMON=str(DAEMON), JELLI_EXTENSION=str(ROOT / 'extensions/coordinator.mjs'))
    if action == 'stop':
        return run(DAEMON, 'rpc', 'daemon_exit')
    if action == 'prepare' or not CLI.is_file():
        prepare()
    if action == 'prepare':
        return
    if action == 'package':
        return package()
    if action == 'check':
        return run(CLI, 'check', 'app/App.tsx')
    run('cargo', 'build', '--locked', '-p', 'jelli')
    if action == 'test':
        run('cargo', 'test', '--locked', '-p', 'jelli')
        run('cargo', 'test', '--locked', '--manifest-path', 'app/native/Cargo.toml')
        for test in ('windows_runtime', 'agent_documents', 'agent_attachments', 'agent_messaging',
                     'agent_events_and_recovery', 'parallel_tasks'):
            run(sys.executable, f'tests/{test}.py')
        return
    if action in ('ui-test', 'live-test'):
        return desktop_test(action == 'live-test')
    if any(os.getenv(k) for k in ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CLAUDECODE', 'JELLI_AUTOMATION']):
        return run(sys.executable, GUARD, CLI, 'run', 'app/App.tsx', '--target', 'windows')
    run(CLI, 'run', 'app/App.tsx', '--target', 'windows')


if __name__ == '__main__':
    main()
