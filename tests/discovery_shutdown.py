"""daemon_exit must reap both idle and still-initializing discovery peers."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import tempfile

from local_setup import custom, running, until


FIXTURE = '''
import json, os, sys, time
from pathlib import Path

marker = Path(sys.argv[1])
marker.write_text(f"{os.getppid()} {os.getpid()}")
if marker.name == 'starting':
    time.sleep(8)
for line in sys.stdin:
    msg = json.loads(line)
    if msg["method"] == "initialize":
        result = {"protocolVersion": 1, "authMethods": []}
    else:
        result = {"sessionId": "session", "models": {
            "availableModels": [{"modelId": "x", "name": "X"}], "currentModelId": "x"}}
    print(json.dumps(dict(id=msg["id"], jsonrpc="2.0", result=result)), flush=True)
# Closing the daemon's pipes must not be enough to make the test pass.
time.sleep(8)
'''


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def test_shutdown():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        script = home / 'acp.py'
        script.write_text(FIXTURE)
        idle, starting = home / 'idle', home / 'starting'
        with running(home) as rpc, ThreadPoolExecutor(max_workers=1) as pool:
            cfg = custom(rpc('snapshot')['settings'])
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='test', connection=proof))
            cfg['acp_args'] = [str(script), str(idle)]
            assert rpc('engine_models', **cfg)
            cfg['acp_args'] = [str(script), str(starting)]
            pending = pool.submit(rpc, 'engine_models', **cfg)
            until(lambda: starting.exists() and starting.stat().st_size, 'initializing peer', 5)
            daemon, ready = map(int, idle.read_text().split())
            parent, loading = map(int, starting.read_text().split())
            assert daemon == parent
            pids = [ready, loading]
            assert all(map(alive, pids)) and not pending.done()
            assert rpc('daemon_exit')
            # A window may submit a turn just after another window requests
            # shutdown. An exiting process must not acknowledge that turn.
            try:
                rpc('chat', id='late-request', text='late')
            except ValueError:
                pass
            else:
                raise AssertionError('The daemon accepted work after confirming shutdown')
            until(lambda: not any(map(alive, pids)), f'discovery peers {pids} to exit', 2)
            try:
                pending.result(timeout=3)
            except ValueError:
                pass  # The interrupted handshake or the daemon connection failed.
            else:
                raise AssertionError('Interrupted discovery unexpectedly succeeded')


if __name__ == '__main__':
    test_shutdown()
