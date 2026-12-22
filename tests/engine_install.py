"""Install through the real daemon with only fixture binaries on PATH."""
import os
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

from local_setup import rejected, running, until


def fake(path, script):
    path.write_text('#!/bin/sh\nset -eu\n' + script)
    path.chmod(0o700)


def gone(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


def test_install():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        tools = home / 'bin'
        tools.mkdir()
        env = {'PATH': str(tools), 'HOME': tmp, 'OPENAI_API_KEY': 'must-not-leak'}
        with patch.dict(os.environ, env, clear=True), running(home) as rpc:
            def wait(engine, status):
                until(lambda: rpc('engine_install_status').get(engine) == status,
                      f'{engine}: {status}', 5)

            commands = rpc('engine_install_commands')
            assert 'amp' not in commands
            assert commands['qoder'] == 'npm install -g @qoder-ai/qodercli'
            rejected(rpc, 'install_engine', id='qoder; echo unexpected')
            rejected(rpc, 'install_engine', id='custom')
            assert not rpc('engine_install_status')
            rpc('install_engine', id='qoder')
            wait('qoder', 'missing_tool')

            fake(tools / 'npm', """
                test -z "${OPENAI_API_KEY-}"
                test -z "${JELLI_HOME-}"
                echo "$*" >> "$HOME/log"
                case "$*" in
                  'install -g @qoder-ai/qodercli')
                    /bin/sleep 0.3
                    echo '#!/bin/sh' > "$HOME/bin/qoder"
                    /bin/chmod +x "$HOME/bin/qoder" ;;
                  'install -g @openai/codex')
                    /bin/sleep 20 &
                    echo $! > "$HOME/pid"
                    wait ;;
                  'install -g @google/gemini-cli') exit 0 ;;
                  *) exit 1 ;;
                esac
            """)
            assert rpc('engine_install_commands')['codex'] == 'npm install -g @openai/codex'
            rpc('install_engine', id='qoder', command='ignored')
            rpc('install_engine', id='qoder')
            wait('qoder', 'ready')
            assert any(r['id'] == 'qoder' and r['detected'] for r in rpc('local_engines'))
            rpc('install_engine', id='qoder')
            wait('qoder', 'ready')
            assert (home / 'log').read_text().splitlines() == ['install -g @qoder-ai/qodercli']

            rpc('install_engine', id='gemini')
            wait('gemini', 'failed')  # exit 0 alone is insufficient
            rpc('install_engine', id='codex')
            until((home / 'pid').exists, 'package subprocess started', 5)
            pid = int((home / 'pid').read_text())
            assert not gone(pid)
            rejected(rpc, 'daemon_exit')
            rpc('cancel_engine_install', id='codex')
            wait('codex', 'cancelled')
            until(lambda: gone(pid), 'package subprocess reaped', 5)

            if sys.platform == 'darwin':
                fake(tools / 'brew', """
                    test "$*" = 'install --cask codex'
                    echo '#!/bin/sh' > "$HOME/bin/codex"
                    /bin/chmod +x "$HOME/bin/codex"
                """)
                assert rpc('engine_install_commands')['codex'] == 'brew install --cask codex'
                rpc('install_engine', id='codex')
                wait('codex', 'ready')


if __name__ == '__main__':
    test_install()
