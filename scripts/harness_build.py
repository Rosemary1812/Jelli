"""Publish a matched native host and daemon once per Rust build, across git worktrees."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
NSH = ROOT / 'toolchain/nsh'
PINNED_NSH = b'b799cb02bf7b01ffec81b2d2df6b42fee56f9b74'
HOST = 'macos/nsh-macos-host'
DAEMON = 'jelli-daemon'


def output(*args, cwd=ROOT):
    return subprocess.check_output(args, cwd=cwd).strip()


def fingerprint(cli):
    # Include dirty and untracked inputs. A branch or commit alone misses local
    # Rust edits and needlessly invalidates every frontend-only worktree.
    digest = hashlib.sha256()

    def add(data):
        digest.update(len(data).to_bytes(8, 'big'))
        digest.update(data)

    for command in ([cli, '--version'], ['rustc', '-vV'], ['cargo', '-V'],
                    ['xcrun', '--show-sdk-path'], ['xcrun', 'clang', '--version']):
        add(output(*command))
    # Frontend-only worktrees can point NSH_BIN at a shared CLI. Without
    # local sources only reuse a build of the unmodified pinned checkout.
    if NSH.exists():
        add(output('git', 'rev-parse', 'HEAD', cwd=NSH))
        add(output('git', 'diff', '--binary', 'HEAD', cwd=NSH))
        for path in output('git', 'ls-files', '--others', '--exclude-standard', '-z', cwd=NSH).split(b'\0'):
            if path:
                add(path)
                add((NSH / os.fsdecode(path)).read_bytes())
    else:
        add(PINNED_NSH)
        add(b'')
    cargo_home = Path(os.getenv('CARGO_HOME', Path.home() / '.cargo'))
    for config in (cargo_home / 'config.toml', cargo_home / 'config'):
        if config.is_file():
            add(config.read_bytes())
    env = {k: v for k, v in os.environ.items() if k.startswith(('RUST', 'CARGO_PROFILE_', 'CARGO_TARGET_',
           'CARGO_ENCODED_', 'CARGO_BUILD_')) or k in ('CC', 'CFLAGS', 'CXX', 'CXXFLAGS', 'SDKROOT', 'MACOSX_DEPLOYMENT_TARGET')}
    # Build output locations and toolchain installation paths do not affect compatibility.
    for name in ('CARGO_TARGET_DIR', 'RUSTUP_HOME'):
        env.pop(name, None)
    add(json.dumps(env, sort_keys=True).encode())
    files = ['Cargo.toml', 'Cargo.lock', 'app/nsh.json', 'scripts/ci-nsh-cargo',
             'scripts/harness_build.py', 'extensions/tools.json', 'extensions/channel-tools.json']
    for folder in ('crates', 'app/native', '.cargo', 'app/.cargo'):
        for root, dirs, names in os.walk(ROOT / folder):
            dirs[:] = [d for d in dirs if d != 'target']
            files.extend(str((Path(root) / name).relative_to(ROOT)) for name in names)
    for name in sorted(files):
        add(name.encode())
        add((ROOT / name).read_bytes())
    return digest.hexdigest()


def compile_pair(cli, stage):
    if not NSH.exists():
        raise RuntimeError('未命中共享构建，请按 docs/build.md 配置 toolchain/nsh 后首次构建')
    env = dict(os.environ, CARGO=str(ROOT / 'scripts/ci-nsh-cargo'))
    env.pop('CARGO_TARGET_DIR', None)
    subprocess.run(['cargo', 'build', '--locked', '-p', 'jelli', '--target-dir', 'target'],
                   cwd=ROOT, env=env, check=True)
    # Let the pinned NSH CLI generate the workspace, just as bundle-preview does.
    env['CARGO_TARGET_DIR'] = str(ROOT / 'app/target')
    subprocess.run([cli, 'build', 'app/App.tsx', '-o', '.local/harness-ui'], cwd=ROOT, env=env, check=True)
    package = 'nsh-app-jelli-native-macos-host'
    subprocess.run([env['CARGO'], 'build', '--manifest-path', 'app/.nsh/rust-describe/Cargo.toml',
                    '-p', package], cwd=ROOT, env=env, check=True)
    (stage / HOST).parent.mkdir()
    for source, name in [(ROOT / 'target/debug' / DAEMON, DAEMON), (ROOT / 'app/target/debug' / package, HOST)]:
        shutil.copyfile(source, stage / name)
        (stage / name).chmod(0o555)


def artifacts(cli):
    cache = ROOT / os.fsdecode(output('git', 'rev-parse', '--git-common-dir')) / 'jelli-harness'
    cache.mkdir(mode=0o700, exist_ok=True)
    key = fingerprint(cli)
    dest = cache / key
    with (cache / (key + '.lock')).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if fingerprint(cli) != key:
            raise RuntimeError('Rust inputs changed while waiting for a build. Retry.')
        if not dest.exists():
            print('Building Jelli', key[:12], flush=True)
            with tempfile.TemporaryDirectory(dir=cache) as folder:
                stage = Path(folder) / 'pair'
                stage.mkdir()
                compile_pair(cli, stage)
                if fingerprint(cli) != key:
                    raise RuntimeError('Rust inputs changed during build. Retry from a stable checkout.')
                stage.rename(dest)
        else:
            print('Reusing Jelli', key[:12], flush=True)
        return dest
