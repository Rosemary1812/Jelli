"""Run creation tests against an isolated main assistant and disposable local CLIs."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from local_setup import ROOT, install_model_fixtures, running


def run():
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory)
        install_model_fixtures(home)
        with running(home, extra_path=directory) as rpc:
            cfg = dict(rpc('snapshot')['settings'], kernel='codex', codex_path=str(home / 'codex'),
                       pi_path=str(home / 'pi'), codex_model='')
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='小满', connection=proof))
            before = rpc('snapshot')['settings']
            cli = os.environ.get('NSH_BIN', str(ROOT / 'toolchain/nsh/target/debug/nsh'))
            subprocess.run([ROOT / "scripts/nsh-isolated", cli, 'test', 'app/CreateAgent.test.tsx', *sys.argv[1:]], cwd=ROOT,
                           env=dict(os.environ, JELLI_HOME=directory), check=True)
            assert rpc('snapshot')['settings'] == before
        with running(home) as rpc:
            agent = next(a for a in rpc('snapshot')['agents'] if a['name'] == '小岛')
            saved = rpc('snapshot', agentId=agent['id'])['settings']
            assert (saved['kernel'], saved['provider'], saved['model']) == ('pi', 'fixture', 'local')


if __name__ == '__main__':
    run()
