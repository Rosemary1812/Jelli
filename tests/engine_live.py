"""Run one signed-in CLI through an isolated daemon, including a daemon restart."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import uuid
from agent_workspace import DAEMON, connect_assistant, until


def seed_pi_profile(daemon, home):
    # Start with a Jelli-owned directory before seeding the legacy config.
    if os.name == 'nt':
        subprocess.run([daemon, 'use-codex-login'], env=dict(os.environ, JELLI_HOME=str(home)),
                       check=True, timeout=15)
    profile = home / 'pi-profile'
    profile.mkdir(parents=True, exist_ok=True)
    (profile / 'models.json').write_text(json.dumps({'providers':{'openai-codex':{'apiKey':"!python3 '/old app/codex-access.py'"}}}))
    (profile / 'auth.json').write_text(json.dumps({
        'openai-codex': {'type': 'api_key', 'key': '!python3 /old/codex-access.py'},
        'other': {'type': 'api_key', 'key': 'test'},
    }))


def check_pi_profile(daemon, home):
    profile = home / 'pi-profile'
    key = json.loads((profile / 'models.json').read_text())['providers']['openai-codex']['apiKey']
    assert 'python' not in key and str(daemon) in key
    assert json.loads((profile / 'auth.json').read_text()) == {'other': {'type': 'api_key', 'key': 'test'}}


def verify(kernel, home):
    daemon = Path(os.getenv('TEST_DAEMON', DAEMON)).resolve()
    env = dict(os.environ, JELLI_HOME=str(home))
    if daemon.parent.name == 'MacOS':
        extension = daemon.parents[1] / 'Resources/extensions/coordinator.mjs'
        assert extension.is_file()
        env['JELLI_EXTENSION'] = str(extension)
    project = home.parent / 'project'
    project.mkdir()
    marker = 'REEF' + uuid.uuid4().hex[:8]
    def rpc(method, **data):
        return json.loads(subprocess.check_output([daemon, 'rpc', method, json.dumps(data)], env=env))
    def start():
        (home / 'endpoint.json').unlink(missing_ok=True)
        command = [daemon]
        if os.getenv('TEST_SANDBOX'):
            command = ['/usr/bin/sandbox-exec', '-f', os.environ['TEST_SANDBOX'], daemon]
        proc = subprocess.Popen(command, cwd=project, env=env)
        try:
            until(lambda: (home / 'endpoint.json').exists(), 'startup', 10)
        except Exception:
            proc.terminate()
            proc.wait(timeout=10)
            raise
        return proc
    def turn(prompt, stop=False):
        mid = str(uuid.uuid4())
        rpc('chat', id=mid, text=prompt)
        deadline = time.monotonic() + 100
        streaming = False
        stopped = False
        while time.monotonic() < deadline:
            view = rpc('snapshot')
            if view['error'] and not (stopped and view['error'] == '执行已停止'):
                raise RuntimeError(view['error'])
            for a in view['approvals']:
                if a['status'] == 'pending':
                    rpc('approval', id=a['id'], decision='decline')
            user = next(m for m in view['messages'] if m['id'] == mid)
            reply = next((m for m in view['messages'] if m['id'] == 'reply:' + mid), {})
            if reply.get('status') == 'streaming' and reply['text']:
                streaming = True
            # The daemon buffers text deltas until message_end. Wait for the
            # engine's turn_started signal so we interrupt an actual accepted turn.
            if stop and not stopped and (streaming or view['activity'] == '正在回复'):
                rpc('main_stop')
                stopped = True
            if view['main_status'] == 'idle' and user['status'] not in ('sending','queued'):
                print(kernel, user['status'], 'streaming', streaming, 'stop', stopped, flush=True)
                if stop:
                    assert stopped and user['status'] == 'cancelled', user['status']
                else:
                    assert marker in reply.get('text',''), reply.get('text','')[:120]
                return
            time.sleep(.04)
        raise TimeoutError(kernel)
    proc = start()
    try:
        cfg = dict(rpc('snapshot')['settings'], kernel=kernel, name='Test', workspace=str(project))
        if kernel == 'pi':
            check_pi_profile(daemon, home)
            cfg.update(provider='openai-codex', model=os.getenv('TEST_PI_MODEL','gpt-6.1-terra'))
        connect_assistant(rpc, cfg, 'Test')
        print(kernel, 'connected', flush=True)
        turn(f'For this chat only, the test code is {marker}. Reply with just this code. Do not use tools or save memories.')
        rpc('daemon_exit')
        proc.wait(timeout=10)
        proc = start()
        turn('Repeat the test code from the previous message. Reply with just the code, no tools.')
        print(kernel, 'resumed', flush=True)
        turn('Output the numbers from 1 through 500, one number per line in words. No tools, no commentary.', True)
        turn(f'Reply with just {marker}. Do not use tools.')
        print(kernel, 'restarted after stop', flush=True)
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp) / 'data'
        if sys.argv[1] == 'pi':
            seed_pi_profile(Path(os.getenv('TEST_DAEMON', DAEMON)).resolve(), home)
        verify(sys.argv[1], home)
