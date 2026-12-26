"""Drive the native UI bridge with isolated databases and a local ACP subprocess."""
from legacy_workspace import write_legacy_workspace
import json
import os
from pathlib import Path
import shlex
import sqlite3
import subprocess
import sys
import tempfile

from agent_workspace import DAEMON, ROOT, until


def run(case):
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        fixture = home / 'devin'
        fixture.write_text('#!/bin/sh\nexec ' + shlex.join([
            sys.executable, str(ROOT / 'tests/acp.py'), 'fixture', 'devin',
        ]) + ' "$@"\n')
        fixture.chmod(0o700)
        env = dict(os.environ, JELLI_HOME=folder, PATH=folder + os.pathsep + os.environ['PATH'])
        def start():
            (home / 'endpoint.json').unlink(missing_ok=True)
            proc = subprocess.Popen([DAEMON], env={**env, 'PATH': folder + ':/usr/bin:/bin'})
            until(lambda: (home / 'endpoint.json').is_file(), 'daemon startup', 10)
            return proc
        def rpc(method):
            return json.loads(subprocess.check_output([DAEMON, 'rpc', method], env=env))

        if case == 'empty detection':
            fixture.unlink()
        if case == 'large inventory':
            for key in ('opencode','codex','claude','cursor-agent','gemini','copilot','kimi','grok','pi'):
                (home / key).symlink_to(fixture)
        if case == 'new assistant':
            second = home / 'opencode'
            second.write_text(fixture.read_text().replace('fixture devin', 'fixture opencode'))
            second.chmod(0o700)
        proc = start()
        try:
            if case == 'migration':
                member_id = rpc('snapshot')['main_agent_id']
                rpc('daemon_exit')
                proc.wait(timeout=10)
                with sqlite3.connect(home / 'jelli.sqlite') as db:
                    state = json.loads(db.execute('SELECT body FROM agents_workspace WHERE id=1').fetchone()[0])
                    member = state['members'][member_id]
                    member['settings'].update(kernel='wuu', name='小岚')
                    member['messages'].append(dict(id='old', role='user', text='之前的对话', reply_to='',
                                                   status='sent', at='2026-12-01T00:00:00Z'))
                    write_legacy_workspace(db, state)
                proc = start()
            cli = os.environ.get('NSH_BIN', str(ROOT / 'toolchain/nsh/target/debug/nsh'))
            subprocess.run([ROOT / "scripts/nsh-isolated", cli, 'test', 'app/AgentSetup.test.tsx', '--filter', case, *sys.argv[1:]],
                           cwd=ROOT, env=env, check=True)
            view = rpc('snapshot')
            if case in ('large inventory', 'empty detection'):
                assert view['setup'] == 'new'
                return
            assert view['setup'] == 'ready' and view['settings']['kernel'] == 'devin'
            if case == 'verified custom ACP':
                assert any(item['name'] == '本机测试' and item['args'] == ['acp']
                           for item in rpc('local_engines'))
            assert view['settings']['name'] == ('潮声' if case == 'new assistant' else '小岚')
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


if __name__ == '__main__':
    run('new assistant')
    run('migration')
    run('large inventory')
    run('empty detection')
    run('verified custom ACP')
