"""Exercise model discovery through the daemon using only disposable CLI fixtures."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shlex
import sys
import tempfile
import time
from unittest.mock import patch

from local_setup import ROOT, rejected, running

PRESETS = json.loads((ROOT / 'crates/jelli/src/engine/presets.json').read_text())


def fixture(home, kernel, args):
    name = args[0] if kernel == 'custom' else kernel
    with (home / 'starts').open('a') as log:
        print(name, file=log)
    if kernel == 'pi':
        profile = os.environ.get('PI_CODING_AGENT_DIR')
        api = dict(id='api', provider='openai')
        local = dict(id='local', provider='other')
        if profile == str(home / 'openai-api'):
            assert 'OPENAI_API_KEY' not in os.environ and 'OPENAI_BASE_URL' not in os.environ
            assert '--models' in args and args[args.index('--models') + 1] == 'openai/*'
            assert (Path(profile) / 'auth.json').exists()
            active = local if (home / 'wrong-provider').exists() else api
            rows = [api, local]
        elif profile == str(home / 'pi-profile'):
            active = dict(id='private', provider='openai-codex')
            rows = [active, api]
        else:
            active = api if (home / 'wrong-provider').exists() else local
            rows = [local, api]
        for line in sys.stdin:
            msg = json.loads(line)
            data = dict(model=active) if msg['type'] == 'get_state' else dict(models=rows)
            print(json.dumps(dict(id=msg['id'], type='response', success=True, data=data)), flush=True)
        return
    if kernel == 'codex':
        import connection
        os.environ.update(FIXTURE_MODE=kernel, FIXTURE_PID=str(home / 'pid'))
        sys.argv = [kernel, *args]
        return connection.fixture()

    if name == 'retry' and (home / 'fail').exists():
        return
    if name == 'concurrent':
        time.sleep(0.4)
    for line in sys.stdin:
        msg = json.loads(line)
        if msg['method'] == 'initialize':
            result = dict(protocolVersion=1, authMethods=[])
        elif msg['method'] == 'session/new':
            result = dict(sessionId='fixture', models=dict(availableModels=[dict(modelId=name, name=name)]))
        else:
            raise AssertionError(msg['method'])
        print(json.dumps(dict(jsonrpc='2.0', id=msg['id'], result=result)), flush=True)


def test_catalog():
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        env = dict(OPENAI_API_KEY='ambient', OPENAI_BASE_URL='https://invalid.example')
        for entry in PRESETS + [dict(kernel='custom', argv=['custom'])]:
            kernel = entry['kernel']
            cli = home / entry['argv'][0]
            cmd = shlex.join([sys.executable, str(Path(__file__).resolve()), folder, kernel])
            cli.write_text('#!/bin/sh\nexec ' + cmd + ' "$@"\n')
            cli.chmod(0o700)
            env['JELLI_' + kernel.upper()] = str(cli)

        def starts():
            return (home / 'starts').read_text().splitlines()

        with patch.dict(os.environ, env), running(home, extra_path=folder) as rpc:
            cfg = dict(rpc('snapshot')['settings'], kernel='codex', codex_path=str(home / 'codex'),
                       pi_path=str(home / 'pi'))
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='Test', connection=proof))
            (home / 'starts').write_text('')

            def models(kernel, **kwargs):
                return [row['id'] for row in rpc('engine_models', **dict(cfg, kernel=kernel, **kwargs))]

            for entry in PRESETS:
                k = entry['kernel']
                expected = {'codex': ['fixture-reasoner'], 'pi': ['local'], 'claude': []}.get(k, [k])
                assert models(k) == expected, k
                assert models(k) == expected, k
                assert starts().count(k) == (0 if k == 'claude' else 1), (k, starts())
                print('PASS', k)

            profile = home / 'pi-profile'
            profile.mkdir(exist_ok=True)
            (profile / 'models.json').write_text('{}')
            assert models('pi', provider='openai-codex') == ['private']
            assert models('pi', provider='other') == ['local']
            assert starts().count('pi') == 3
            rejected(models, 'pi', provider='openai')
            rpc('save_open_ai_key', key='sk-test-example-key-1234567890')
            assert models('pi', provider='openai') == ['api']
            (home / 'wrong-provider').touch()
            rejected(models, 'pi', provider='openai')
            rejected(rpc, 'switch_engine', **dict(cfg, kernel='pi', provider=''))
            (home / 'wrong-provider').unlink()
            assert models('pi', provider='openai') == ['api']
            print('PASS isolated Pi catalogs, provider defaults and cache isolation')

            def custom(arg):
                return models('custom', acp_name='Fixture', acp_command=str(home / 'custom'), acp_args=[arg])

            for arg in ('A', 'B', 'A'):
                assert custom(arg) == [arg]
            assert starts().count('A') == starts().count('B') == 1

            with ThreadPoolExecutor(6) as pool:
                assert list(pool.map(custom, ['concurrent'] * 6)) == [['concurrent']] * 6
            assert starts().count('concurrent') == 1

            (home / 'fail').touch()
            rejected(custom, 'retry')
            (home / 'fail').unlink()
            assert custom('retry') == ['retry']
            assert starts().count('retry') == 2
            print('PASS custom argument isolation, concurrent reads and retry')


if __name__ == '__main__':
    if len(sys.argv) > 1:
        fixture(Path(sys.argv[1]), sys.argv[2], sys.argv[3:])
    else:
        test_catalog()
