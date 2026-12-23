"""Exercise the no-prompt connection helper against disposable local CLIs."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest

HELPER = Path(__file__).resolve().parents[1] / 'target/debug/jelli-daemon'


def fixture():
    mode = os.environ['FIXTURE_MODE']
    Path(os.environ['FIXTURE_PID']).write_text(str(os.getpid()))
    assert not os.environ.get('JELLI_ENGINE_TOKEN')
    if mode == 'timeout':
        signal.pause()
    if mode == 'claude':
        assert sys.argv[1:] == ['auth', 'status', '--json']
        print(json.dumps({'loggedIn': True}, indent=2))
        return
    api = os.environ.get('PI_CODING_AGENT_DIR') == str(Path(os.environ['FIXTURE_PID']).parent / 'openai-api')
    model = dict(provider='openai', id='api-model', name='API model') if api else dict(provider='fixture', id='local')
    for line in sys.stdin:
        msg = json.loads(line)
        method = msg.get('method') or msg.get('type')
        if method == 'initialize':
            result = {'protocolVersion': 1, 'authMethods': []}
        elif method == 'initialized':
            continue
        elif method == 'account/read':
            Path('account-read').touch()
            if mode == 'slow-account':
                time.sleep(8.5)
            result = {'requiresOpenaiAuth': True, 'account': None if mode == 'no-login' else {'type': 'apiKey'}}
        elif method == 'skills/list':
            assert mode == 'codex' and msg['params']['cwds'] == [os.getcwd()]
            entry = dict(name='tide-chart', description='Read tide observations', enabled=True)
            result = {'data': [dict(cwd='/other', skills=[dict(entry, name='foreign')]),
                               dict(cwd=os.getcwd(), skills=[entry, dict(entry, enabled=False, name='disabled'),
                                    dict(entry, name='same'), dict(entry, name='same')])]}
        elif method == 'model/list':
            result = {'data': [{'model': 'fixture-reasoner', 'displayName': 'Reasoner',
                               'supportedReasoningEfforts': [{'reasoningEffort': 'high'}]}]}
        elif method == 'get_state':
            assert '--no-session' in sys.argv
            print(json.dumps({'id':msg['id'], 'type':'response', 'success':True, 'data':{'model':model}}), flush=True)
            continue
        elif method == 'get_available_models':
            print(json.dumps({'id':msg['id'], 'type':'response', 'success':True, 'data':{'models':[model]}}), flush=True)
            continue
        elif mode == 'model-ignored' and method in ('session/new', 'session/set_config_option'):
            result = {'sessionId': 'check', 'configOptions': [{
                'category': 'model', 'id': 'model', 'currentValue': 'old',
                'options': [{'value': 'old'}, {'value': 'local'}]}]}
        elif method == 'session/new':
            assert msg['params'] == {'cwd': os.getcwd(), 'mcpServers': []}
            assert sys.argv[1:] == ['--arg with space']
            result = {'sessionId': 'check', 'models': {'currentModelId': 'local'}}
        elif method == 'session/set_model':
            assert msg['params'] == {'sessionId': 'check', 'modelId': 'local'}
            result = {}
        else:
            raise AssertionError('Unexpected request ' + str(method))
        print(json.dumps({'id':msg['id'], 'result':result}), flush=True)


class ConnectionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.pid = self.root / 'pid'
        self.cli = self.root / 'agent'
        self.cli.write_text('#!' + sys.executable + '\n' + Path(__file__).read_text())
        self.cli.chmod(0o700)
        self.settings = dict(kernel='', pi_path=str(self.cli), codex_path=str(self.cli),
                             acp_command=str(self.cli), acp_args=['--arg with space'],
                             acp_model='local', provider='', model='')

    def check(self, kernel, mode='', action='probe'):
        env = dict(os.environ, PATH=str(self.root), FIXTURE_PID=str(self.pid),
                   FIXTURE_MODE=mode or kernel, JELLI_CLAUDE=str(self.cli),
                   JELLI_ENGINE_TOKEN='daemon-only-test-token')
        return subprocess.run([str(HELPER), 'connection', action], cwd=self.root, env=env,
                              input=json.dumps(dict(self.settings, kernel=kernel)),
                              capture_output=True, text=True, timeout=12)

    def test_discovery_does_not_start_a_cli(self):
        proc = self.check('', action='discover')
        self.assertEqual(json.loads(proc.stdout), ['codex', 'claude', 'pi'])
        self.assertFalse(self.pid.exists())

    def test_metadata_distinguishes_authentication_from_installation(self):
        for kernel, mode, auth in [('codex', 'codex', 'authenticated'), ('codex', 'no-login', 'required'),
                                   ('claude', 'claude', 'authenticated'), ('pi', 'pi', '')]:
            with self.subTest(kernel=kernel, mode=mode):
                info = json.loads(self.check(kernel, mode=mode, action='metadata').stdout)
                self.assertEqual(info, dict(account='', plan='', auth=auth, version=''))
        self.pid.unlink(missing_ok=True)
        self.assertNotEqual(self.check('custom', action='metadata').returncode, 0)
        self.assertFalse(self.pid.exists())

    def test_supported_handshakes(self):
        for kernel in ('codex', 'claude', 'pi', 'custom'):
            with self.subTest(kernel=kernel):
                proc = self.check(kernel)
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertEqual(json.loads(proc.stdout), True)

    def test_acp_refuses_explicit_model_mismatch(self):
        proc = self.check('custom', 'model-ignored')
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn('未使用所选模型', proc.stderr)

    def test_model_capabilities_and_unavailable_selection(self):
        catalog = self.check('codex', action='models')
        self.assertEqual(json.loads(catalog.stdout), [
            dict(id='fixture-reasoner', label='Reasoner', provider='', efforts=['high'])])
        self.settings.update(codex_model='fixture-reasoner', thinking_effort='high')
        self.assertEqual(self.check('codex').returncode, 0)
        self.settings.update(thinking_effort='medium')
        self.assertIn('不支持', self.check('codex').stderr)
        self.settings.update(codex_model='missing')
        self.assertIn('不可用', self.check('codex').stderr)
        self.assertEqual(json.loads(self.check('claude', action='models').stdout), [])

    def test_codex_catalog_skips_account_read_but_probe_requires_login(self):
        self.settings.update(codex_model='fixture-reasoner')
        catalog = self.check('codex', 'no-login', action='models')
        self.assertFalse((self.root / 'account-read').exists())
        self.assertEqual(catalog.returncode, 0, catalog.stderr)
        self.assertEqual(json.loads(catalog.stdout)[0]['id'], 'fixture-reasoner')

        probe = self.check('codex', 'no-login')
        self.assertTrue((self.root / 'account-read').exists())
        self.assertNotEqual(probe.returncode, 0)
        self.assertIn('codex login', probe.stderr)

    def test_slow_codex_account_lookup(self):
        proc = self.check('codex', 'slow-account')
        self.assertEqual(proc.returncode, 0, proc.stderr)

    def test_login_required(self):
        proc = self.check('codex', 'no-login')
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn('codex login', proc.stderr)

    def test_missing_executable(self):
        self.settings['codex_path'] = str(self.root / 'missing')
        proc = self.check('codex')
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn('找不到', proc.stderr)

    def test_timeout_cleans_up(self):
        proc = self.check('custom', 'timeout')
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn('超时', proc.stderr)
        with self.assertRaises(ProcessLookupError):
            os.kill(int(self.pid.read_text()), 0)


if __name__ == '__main__':
    if os.environ.get('FIXTURE_MODE'):
        fixture()
    else:
        unittest.main()
