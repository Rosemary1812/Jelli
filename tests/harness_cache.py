"""Exercise cache isolation without building Rust in the test suite."""
import multiprocessing
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import harness_build as build


def make_pair(cli, stage):
    with (stage.parent.parent / 'calls').open('a') as log:
        log.write('build\n')
    (stage / build.HOST).parent.mkdir()
    for name in (build.HOST, build.DAEMON):
        (stage / name).write_text(cli)


def run():
    assert (build.artifacts('test') / build.HOST).read_text() == 'test'


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as temp, patch.object(build, 'output', return_value=temp.encode()), \
            patch.object(build, 'compile_pair', make_pair), patch.object(build, 'fingerprint', return_value='key') as key:
        processes = [multiprocessing.get_context('fork').Process(target=run) for _ in range(4)]
        for process in processes:
            process.start()
        for process in processes:
            process.join(10)
            assert process.exitcode == 0
        key.return_value = 'changed'
        run()
        assert (Path(temp) / 'jelli-harness/calls').read_text().splitlines() == ['build', 'build']

    # A clean checkout and a frontend-only worktree without NSH sources must
    # agree, including when the latter has a different UI and no target/.
    def tool(*args, **kwargs):
        return build.PINNED_NSH if 'rev-parse' in args else b''

    with tempfile.TemporaryDirectory() as temp, patch.object(build, 'output', tool):
        root = Path(temp)
        for name in ('Cargo.toml', 'Cargo.lock', 'app/nsh.json', 'scripts/ci-nsh-cargo',
                     'scripts/harness_build.py', 'extensions/tools.json', 'extensions/channel-tools.json',
                     'app/native/src/lib.rs', 'crates/jelli/src/lib.rs', 'app/App.tsx'):
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).touch()
        with patch.object(build, 'ROOT', root), patch.object(build, 'NSH', root / 'nsh'):
            base = build.fingerprint('test')
            (root / 'nsh').mkdir()
            (root / 'app/App.tsx').write_text('different UI')
            assert build.fingerprint('test') == base
            for name in ('app/native/src/lib.rs', 'crates/jelli/src/lib.rs', 'extensions/tools.json', 'Cargo.lock'):
                (root / name).write_text('changed')
                assert build.fingerprint('test') != base
                (root / name).write_text('')
            with patch.dict(build.os.environ, RUSTFLAGS='-C opt-level=2'):
                assert build.fingerprint('test') != base
