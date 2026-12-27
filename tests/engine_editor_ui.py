"""Run the engine dialog against disposable Codex and Pi executables."""
import os
from pathlib import Path
from unittest.mock import patch
import subprocess
import tempfile

from local_setup import ROOT, install_model_fixtures, running


def run():
    cli = os.environ.get('NSH_BIN', str(ROOT / 'toolchain/nsh/target/debug/nsh'))
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory)
        install_model_fixtures(home)
        # The daemon sees only disposable package managers, never developer tools.
        for tool in ('brew', 'npm'):
            path = home / tool
            path.write_text("""#!/bin/sh
case "$*" in
  'install --cask claude-code'|*'@anthropic-ai/claude-code') ;;
  *) exit 1 ;;
esac
sleep 1
printf '#!/bin/sh\\nexit 1\\n' > "${0%/*}/claude"
chmod +x "${0%/*}/claude"
""")
            path.chmod(0o700)
        # Settings reads metadata for detected tools. Never probe the developer's CLIs.
        test_env = dict(os.environ, JELLI_HOME=directory)
        with patch.dict(os.environ, {'PATH': '/usr/bin:/bin'}), running(home, extra_path=directory) as rpc:
            cfg = dict(rpc('snapshot')['settings'], kernel='codex', codex_path=str(home / 'codex'),
                       pi_path=str(home / 'pi'), codex_model='', thinking_effort='')
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='小满', connection=proof))
            assert rpc('agent_skills', workspace='/other') == [dict(name='tide-chart', description='Read tide observations', reference='$tide-chart')]
            subprocess.run([ROOT / "scripts/nsh-isolated", cli, 'test', 'app/AgentEngineEditor.test.tsx'], cwd=ROOT,
                           env=test_env, check=True)
            assert not rpc('has_open_ai_key')
            rpc('save_open_ai_key', key='sk-test-example-key-1234567890')
            credential = home / 'openai-api' / 'auth.json'
            before = credential.read_bytes()
            subprocess.run([ROOT / "scripts/nsh-isolated", cli, 'test', 'app/SavedPiCredentials.test.tsx'], cwd=ROOT,
                           env=test_env, check=True)
        with running(home) as rpc:
            snapshot = rpc('snapshot')
            assert not [m for m in snapshot['messages'] if m['role'] == 'user'], 'choosing a skill sent a chat message'
            saved = snapshot['settings']
            assert rpc('has_open_ai_key') and credential.read_bytes() == before
            assert (saved['kernel'], saved['codex_model'], saved['thinking_effort']) == (
                'codex', 'fixture-reasoner', 'high')


if __name__ == '__main__':
    run()
