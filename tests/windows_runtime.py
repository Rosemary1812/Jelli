"""Exercise Windows startup, restart and private desktop RPC without a signed-in agent."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
import http.client
import json
import msvcrt
import os
from pathlib import Path
import subprocess
import tempfile
import time

from agent_workspace import DAEMON, until


@contextmanager
def isolated_home(parent=None):
    tmp = tempfile.TemporaryDirectory(prefix='windows-', dir=parent)
    try:
        yield Path(tmp.name)
    finally:
        # Windows can release daemon.lock slightly before the SQLite mapping.
        for _ in range(100):
            try:
                tmp.cleanup()
                break
            except PermissionError:
                time.sleep(.05)
        else:
            tmp.cleanup()


def stopped(home):
    try:
        with (home / 'daemon.lock').open('r+b') as lock:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            return True
    except PermissionError:
        return False


def reject_unrelated_directory(root):
    # Even a status check can initialize the daemon. Never take ownership of
    # a project, or propagate a new ACL into its existing files and subfolders.
    daemon = Path(os.getenv('TEST_DAEMON', DAEMON)).resolve()
    project = root / '项目 files'
    sub = project / 'sub'
    sub.mkdir(parents=True)
    note = sub / 'notes.txt'
    note.write_bytes(b'unchanged')
    icacls = Path(os.environ['SystemRoot']) / 'System32/icacls.exe'

    def permissions():
        return [subprocess.check_output([icacls, p]) for p in (project, sub, note)]

    before = permissions()
    env = dict(os.environ, JELLI_HOME=str(project))
    for args in (['cli', '--workspace', project, '--json', 'status'], ['ensure'], ['use-codex-login'], []):
        try:
            result = subprocess.run([daemon, *args], capture_output=True, timeout=10,
                                    env=dict(env, JELLI_HOME=str(root / 'unused')) if args[:1] == ['cli'] else env)
            assert result.returncode != 0 and b'JELLI_HOME' in result.stdout + result.stderr
        finally:
            if (project / 'endpoint.json').exists() and not stopped(project):
                subprocess.run([daemon, 'rpc', 'daemon_exit'], env=env, timeout=10, check=True)
                until(lambda: stopped(project), 'unexpected daemon shutdown', 10)
        assert permissions() == before
        assert set(project.rglob('*')) == {sub, note} and note.read_bytes() == b'unchanged'
    assert not (root / 'unused').exists()


def smoke(home):
    from engine_live import check_pi_profile, seed_pi_profile
    daemon = Path(os.getenv('TEST_DAEMON', DAEMON)).resolve()
    env = dict(os.environ, JELLI_HOME=str(home), JELLI_CODEX=str(daemon))

    def command(*args):
        return subprocess.check_output([daemon, *args], env=env, timeout=25)

    def rpc(method, **args):
        return json.loads(command('rpc', method, json.dumps(args)))

    def endpoint():
        return json.loads((home / 'endpoint.json').read_bytes())

    def exit_daemon():
        rpc('daemon_exit')
        until(lambda: stopped(home), 'daemon lock release', 10)

    def launch(_):
        command('ensure')
        return endpoint()['address']

    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            addresses = set(pool.map(launch, range(4)))
        assert len(addresses) == 1
        first = endpoint()
        assert first['address'].startswith('127.0.0.1:')
        agent = rpc('snapshot')['main_agent_id']
        assert 'codex' in rpc('discover_agents')
        assert rpc('status')['notification'] == 'unavailable'
        path = home / 'attachments' / '0-中文 资料.txt'
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(b'hello')
        files = rpc('attachment_preview', text=f'- `{path}`')['files']
        assert len(files) == 1 and files[0]['size'] == 5 and files[0]['name'] == '中文 资料.txt'
        # Result presentation also writes a private copy. Keep testing this
        # path separately from the input picker, including daemon restart.
        source = home / 'workspace' / '中文 结果.txt'
        source.write_bytes(b'archived output')
        result = rpc('present_files', files=[{'path': str(source)}], caption='完成')
        source.unlink()
        exit_daemon()
        seed_pi_profile(daemon, home)
        # Exercise CLI's --workspace child on Windows, with an unrelated default home.
        status = json.loads(subprocess.check_output(
            [daemon, 'cli', '--workspace', home, '--json', 'status'],
            env=dict(env, JELLI_HOME=str(home / 'unused')), timeout=25))
        assert Path(status['workspace']) == home
        check_pi_profile(daemon, home)
        assert not (home / 'unused').exists()
        assert rpc('snapshot')['main_agent_id'] == agent
        group = next(g for m in rpc('snapshot')['messages'] for g in m['content']
                     if g['id'] == result['presentationId'])
        stored = Path(json.loads(group['data'])['files'][0]['path'])
        assert stored.read_bytes() == b'archived output'
        second = endpoint()
        assert second['token'] != first['token']
        with closing(http.client.HTTPConnection(second['address'], timeout=5)) as conn:
            conn.request('POST', '/rpc', '{"method":"snapshot","args":{}}',
                         {'Authorization': 'Bearer ' + first['token']})
            result = json.loads(conn.getresponse().read())
            assert 'error' in result and 'result' not in result
    finally:
        if (home / 'endpoint.json').is_file() and not stopped(home):
            exit_daemon()


if __name__ == '__main__':
    with isolated_home() as root:
        reject_unrelated_directory(root)
        smoke(root / '水母 Windows')
    print('PASS existing directory ACL preservation, Pi profile migration, concurrent startup, local discovery, Unicode attachments, CLI restart, token rotation and shutdown')
