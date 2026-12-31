"""Capture same-state NSH screenshots and layout boxes from a disposable workspace."""
import argparse
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile

from harness_build import ROOT, DAEMON, artifacts
from harness_live import backend, project_at
from harness_scenes import prepare


def snapshots(log, options):
    frames = {}
    for line in log.splitlines():
        if '@@layout ' not in line:
            continue
        frame = json.loads(line.split('@@layout ', 1)[1])
        theme = frame.pop('colorScheme')
        if theme in frames or (frame['width'], frame['height']) != (options['width'], options['height']):
            raise ValueError('Duplicate or mismatched capture')
        if [n['id'] for n in frame['nodes']] != list(options['selectors']):
            raise ValueError('Incomplete capture')
        frames[theme] = frame
    if set(frames) != {'light', 'dark'}:
        raise ValueError('Missing NSH layout log for light or dark')
    return frames


def validate_size(path, frame):
    # check-harness-images.swift already decoded this PNG. NSH reports logical points.
    with path.open('rb') as png:
        png.seek(16)
        w, h = struct.unpack('>II', png.read(8))
    if (w, h) not in [(frame['width'] * scale, frame['height'] * scale) for scale in (1, 2)]:
        raise ValueError(f"{path}: got {w}x{h} for {frame['width']}x{frame['height']} pt")


def capture(cli, out, spec, width, height):
    pair = artifacts(cli)
    with tempfile.TemporaryDirectory(prefix='layout-') as temp:
        folder = Path(temp)
        with backend(folder, pair / DAEMON) as rpc:
            prepare(folder / 'workspace', spec['scene'], rpc)
            project = project_at(folder)
            # Native hosts use the manifest size even when open() specifies a viewport.
            manifest = project / 'nsh.json'
            config = json.loads(manifest.read_text())
            config['window']['defaultSize'] = dict(width=width, height=height)
            manifest.write_text(json.dumps(config))
            test = project / 'LayoutProbe.test.tsx'
            shutil.copyfile(ROOT / 'scripts' / test.name, test)
            options = dict(width=width, height=height, selectors=spec['selectors'],
                           ready=spec['ready'], output=str(out))
            (project / 'probe.json').write_text(json.dumps(options))
            result = subprocess.run([ROOT / 'scripts/nsh-isolated', cli, 'test', test, '--target', 'macos'],
                env=dict(rpc.env, NSH_RUNTIME=str(pair), NSH_VERBOSE='true'),
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=90)
            if result.returncode:
                print(result.stdout[-3000:], file=sys.stderr)
                result.check_returncode()
            return snapshots(result.stdout, options)


def main(cli, args):
    parser = argparse.ArgumentParser(prog='./scripts/dev measure')
    parser.add_argument('--spec', type=Path, default=Path(__file__).with_name('sidebar-layout.json'))
    parser.add_argument('--width', type=int, default=1000)
    parser.add_argument('--height', type=int, default=780)
    parser.add_argument('--engine', type=Path, help='Path to audit.mjs (omit for raw capture)')
    opts = parser.parse_args(args)
    if min(opts.width, opts.height) < 1:
        parser.error('Width and height must be positive')
    if opts.engine and not opts.engine.is_file():
        parser.error('Missing measurement engine')
    spec = json.loads(opts.spec.read_text())
    if not spec['selectors']:
        parser.error('At least one selector is required')
    parent = ROOT / '.local/layout'
    parent.mkdir(parents=True, exist_ok=True)
    out = Path(tempfile.mkdtemp(dir=parent))
    frames = capture(cli, out, spec, opts.width, opts.height)
    subprocess.run(['swift', ROOT / 'scripts/check-harness-images.swift',
                    *(out / (key + '.png') for key in frames)], check=True)
    for theme, frame in frames.items():
        validate_size(out / (theme + '.png'), frame)
    rules = out / 'rules.json'
    rules.write_text(json.dumps(spec['rules'], indent=2))
    (out / 'spec.json').write_text(json.dumps(spec, ensure_ascii=False, indent=2))
    code = 0
    for theme, frame in frames.items():
        path = out / (theme + '.json')
        path.write_text(json.dumps(frame, indent=2))
        if opts.engine:
            result = subprocess.run(['node', opts.engine, path, rules, out / theme, out / (theme + '.png')])
            code = max(code, result.returncode if result.returncode >= 0 else 2)
    print(out)
    return code


if __name__ == '__main__':
    sys.exit(main(sys.argv[1], sys.argv[2:]))
