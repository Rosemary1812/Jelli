"""Default engine choices must work when optional model operations fail."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import shlex
import sys
import tempfile
import time

from local_setup import custom, rejected, running, until


def fixture(home):
    waiting = None
    for line in sys.stdin:
        request = json.loads(line)
        method = request['method']
        if method == 'initialized':
            continue
        reply = dict(id=request['id'], jsonrpc='2.0')
        if method == 'initialize':
            reply['result'] = dict(protocolVersion=1, authMethods=[])
        elif method == 'session/new':
            reply['result'] = dict(sessionId='session', models=dict(
                availableModels=[dict(modelId='x', name='X')], currentModelId='x'))
        elif method == 'session/set_model':
            reply['error'] = dict(code=-32601, message='set_model not supported')
        elif method == 'account/read' and (home / 'pipeline').exists():
            waiting = request['id']
            continue
        elif method == 'model/list' and (home / 'pipeline').exists():
            item = 'x' if not (home / 'withdrawn').exists() else 'y'
            reply['result'] = dict(data=[dict(model=item, displayName=item)])
        elif method == 'account/read':
            (home / 'checked').touch()
            reply['result'] = dict(account=dict(type='chatgpt'))
        elif method == 'model/list':
            (home / 'loading').touch()
            time.sleep(1)
            reply['error'] = dict(code=-1, message='model/list not available')
        else:
            raise AssertionError(method)
        print(json.dumps(reply), flush=True)
        if waiting is not None:
            print(json.dumps(dict(id=waiting, result=dict(account=dict(type='chatgpt')))), flush=True)
            waiting = None


def test_defaults():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        cli = home / 'fixture'
        cmd = shlex.join([sys.executable, str(Path(__file__).resolve()), tmp])
        cli.write_text('#!/bin/sh\nexec ' + cmd + ' "$@"\n')
        cli.chmod(0o700)
        with running(home) as rpc:
            cfg = custom(rpc('snapshot')['settings'])
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='Test', connection=proof))
            acp = dict(cfg, acp_command=str(cli), acp_args=[], acp_model='', acp_name='Other')
            assert rpc('engine_models', **acp)[0]['id'] == 'x'
            assert rpc('switch_engine', **acp)
            assert rpc('snapshot')['settings']['acp_command'] == str(cli)
            rejected(rpc, 'switch_engine', **dict(acp, acp_model='x'))
            assert rpc('snapshot')['settings']['acp_model'] == ''
            print('PASS ACP default works without set_model and explicit overrides still fail')

            codex = dict(cfg, kernel='codex', codex_path=str(cli), codex_model='')
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(rejected, rpc, 'engine_models', **codex)
                until((home / 'loading').exists, 'Codex model list request', 5)
                assert not pending.done()
                assert rpc('switch_engine', **codex)
                pending.result(timeout=5)
            assert (home / 'checked').exists()
            assert rpc('snapshot')['settings']['kernel'] == 'codex'
            print('PASS Codex default checks the account despite a concurrent model list error')

            (home / 'pipeline').touch()
            assert rpc('engine_models', **codex)[0]['id'] == 'x'
            assert rpc('switch_engine', **dict(codex, codex_model='x'))
            (home / 'withdrawn').touch()
            rejected(rpc, 'switch_engine', **dict(codex, codex_model='x'))
            assert rpc('snapshot')['settings']['codex_model'] == 'x'
            print('PASS out-of-order Codex replies and live model withdrawal')


if __name__ == '__main__':
    if len(sys.argv) > 1:
        fixture(Path(sys.argv[1]))
    else:
        test_defaults()
