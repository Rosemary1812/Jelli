"""Run the engine dialog against disposable Codex and Pi executables."""
import os
from pathlib import Path
import subprocess
import tempfile

from local_setup import ROOT, install_model_fixtures, running


def run():
    cli = os.environ.get('NSH_BIN', str(ROOT / 'toolchain/nsh/target/debug/nsh'))
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory)
        install_model_fixtures(home)
        with running(home, extra_path=directory) as rpc:
            cfg = dict(rpc('snapshot')['settings'], kernel='codex', codex_path=str(home / 'codex'),
                       pi_path=str(home / 'pi'), codex_model='', thinking_effort='')
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='小满', connection=proof))
            subprocess.run([cli, 'test', 'app/AgentEngineEditor.test.tsx'], cwd=ROOT,
                           env=dict(os.environ, PERSONAL_HOME=directory), check=True)
        with running(home) as rpc:
            saved = rpc('snapshot')['settings']
            assert (saved['kernel'], saved['codex_model'], saved['thinking_effort']) == (
                'codex', 'fixture-reasoner', 'high')


if __name__ == '__main__':
    run()
