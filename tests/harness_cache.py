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
