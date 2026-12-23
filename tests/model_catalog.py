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
from agent_workspace import until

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
            if msg['type'] == 'prompt':
                assert profile == str(home / 'openai-api')
                with (home / 'prompts').open('a') as stream:
                    print(msg['id'], file=stream)
                key = json.loads((Path(profile) / 'auth.json').read_text())['openai']['key']
                print(json.dumps(dict(type='message_end', message=dict(role='assistant',
                      errorMessage='401 Unauthorized: Bearer ' + key))), flush=True)
                print(json.dumps(dict(type='agent_settled')), flush=True)
                continue
            if profile not in (str(home / 'openai-api'), str(home / 'pi-profile')):
                active = api if (home / 'wrong-provider').exists() else local
            data = dict(model=active) if msg['type'] == 'get_state' else dict(models=rows)
            print(json.dumps(dict(id=msg['id'], type='response', success=True, data=data)), flush=True)
        return
    if kernel == 'codex':
        if (home / 'pause-list').exists():
            (home / 'refreshing').touch()
            until(lambda: not (home / 'pause-list').exists(), 'release catalog read', 8)
        import connection
        os.environ.update(FIXTURE_MODE='no-login' if (home / 'logout').exists() else kernel, FIXTURE_PID=str(home / 'pid'))
        sys.argv = [kernel, *args]
        return connection.fixture()

    if kernel == 'qoder':
        time.sleep(float(os.environ.get('FIXTURE_QODER_DELAY', '0')))
    if name in ('retry', 'eof') and (home / 'fail').exists():
        return
    if name == 'concurrent':
        time.sleep(0.4)
    for line in sys.stdin:
        msg = json.loads(line)
        if msg['method'] == 'initialize':
            result = dict(protocolVersion=1, authMethods=[])
        elif msg['method'] == 'session/new':
            assert Path(msg['params']['cwd']).samefile(Path.cwd())
            options = [name, 'alternate', 'refused'] if kernel == 'qoder' else [name]
            result = dict(sessionId='fixture', models=dict(availableModels=[dict(modelId=m, name=m) for m in options]))
            if kernel == 'qoder':
                result['models']['currentModelId'] = 'qoder'
        elif msg['method'] == 'session/set_model' and name == 'removed':
            result = {}
        elif msg['method'] == 'session/set_model' and kernel == 'qoder':
            selection = msg['params']['modelId']
            with (home / 'selections').open('a') as log:
                print(selection, file=log)
            result = dict(currentModelId='other' if selection == 'refused' else selection)
        else:
            raise AssertionError(msg['method'])
        print(json.dumps(dict(jsonrpc='2.0', id=msg['id'], result=result)), flush=True)
        if name == 'eof' and msg['method'] == 'session/new':
            os.close(1)
            (home / 'closed').touch()
            time.sleep(15)
            return


def test_switch():
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        env = {}
        for kernel in ('pi', 'qoder', 'codex'):
            cli = home / kernel
            cmd = shlex.join([sys.executable, str(Path(__file__).resolve()), folder, kernel])
            cli.write_text('#!/bin/sh\nexec ' + cmd + ' "$@"\n')
            cli.chmod(0o700)
            env['JELLI_' + kernel.upper()] = str(cli)
        with patch.dict(os.environ, env), running(home) as rpc:
            cfg = dict(rpc('snapshot')['settings'], kernel='pi', pi_path=str(home / 'pi'))
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='Test', connection=proof))
            qoder = dict(cfg, kernel='qoder', acp_model='qoder')

            def measure(method, settings):
                start = time.monotonic()
                rpc(method, **settings)
                print(method, settings['kernel'], settings.get('acp_model'), round(time.monotonic()-start, 3))

            measure('engine_models', qoder)
            measure('switch_engine', qoder)
            measure('switch_engine', dict(qoder, acp_model='alternate'))
            measure('switch_engine', dict(qoder, acp_model=''))
            codex = dict(cfg, kernel='codex', codex_path=str(home / 'codex'), codex_model='fixture-reasoner')
            measure('engine_models', codex)
            measure('engine_models', cfg)
            measure('switch_engine', codex)
            measure('switch_engine', cfg)
            measure('engine_models', qoder)
            measure('switch_engine', qoder)
            rejected(rpc, 'switch_engine', **dict(qoder, acp_model='refused'))
            assert rpc('snapshot')['settings']['acp_model'] == 'qoder'
            assert (home / 'starts').read_text().splitlines().count('qoder') == 1
            assert (home / 'selections').read_text().splitlines() == ['qoder', 'alternate', 'qoder', 'qoder', 'refused']
            starts = (home / 'starts').read_text().splitlines()
            assert starts.count('codex') == 1 and starts.count('pi') == 2, starts
            assert Path(cfg['workspace'], 'account-read').exists()
            assert rpc('daemon_exit')
            print('PASS one ACP initialization, validated reselection and rejection without mutation')


        # A blocked refresh must not block the first paint after restart.
        # Neither a cached model nor a valid login from the previous process
        # can authorize a switch when the new live account check fails.
        cache = home / 'model-catalogs' / 'codex.json'
        assert cache.exists() and str(home) not in cache.read_text()
        assert cache.stat().st_mode & 0o077 == 0
        (home / 'pause-list').touch()
        (home / 'logout').touch()
        with patch.dict(os.environ, env), running(home) as rpc:
            with ThreadPoolExecutor(1) as pool:
                read = pool.submit(rpc, 'engine_models', **codex)
                try:
                    until((home / 'refreshing').exists, 'background refresh', 5)
                    assert read.result(timeout=2)[0]['id'] == 'fixture-reasoner'
                finally:
                    (home / 'pause-list').unlink()
            rejected(rpc, 'switch_engine', **codex)
            assert rpc('snapshot')['settings']['kernel'] == 'qoder'
            assert rpc('daemon_exit')
            print('PASS fast restart display with live login rejection')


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
                if k == 'qoder':
                    expected = ['qoder', 'alternate', 'refused']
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

            api = dict(cfg, kernel='pi', provider='openai', model='')
            rpc('switch_engine', **api)
            rpc('chat', id='key-rejected', text='hello')
            until(lambda: rpc('snapshot')['main_status'] == 'error', 'invalid key response', 10)
            snapshot = rpc('snapshot')
            assert snapshot['error'] == 'invalid_api_key'
            assert 'sk-test-example-key' not in json.dumps(snapshot)
            rpc('save_open_ai_key', key='sk-test-replaced-key-1234567890')
            assert rpc('snapshot')['main_status'] == 'idle'
            assert (home / 'prompts').read_text().splitlines() == ['key-rejected']
            rpc('remove_open_ai_key')
            rejected(models, 'pi', provider='openai')
            rpc('switch_engine', **cfg)
            assert rpc('snapshot')['settings']['kernel'] == 'codex'
            print('PASS isolated API runtime, redaction, replacement without replay and removal')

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

            candidate = dict(cfg, kernel='custom', acp_command=str(home / 'custom'), acp_name='Fixture')
            assert custom('eof') == ['eof']
            until((home / 'closed').exists, 'discovery stdout closed', 5)
            (home / 'fail').touch()
            rejected(rpc, 'switch_engine', **dict(candidate, acp_args=['eof'], acp_model=''))
            assert starts().count('eof') == 2
            assert custom('removed') == ['removed']
            (home / 'custom').unlink()
            rejected(rpc, 'switch_engine', **dict(candidate, acp_args=['removed'], acp_model='removed'))
            assert rpc('snapshot')['settings']['kernel'] == 'codex'
            print('PASS disconnected default and removed executable both preserve the previous engine')


if __name__ == '__main__':
    if len(sys.argv) > 1:
        fixture(Path(sys.argv[1]), sys.argv[2], sys.argv[3:])
    else:
        test_switch()
        test_catalog()
