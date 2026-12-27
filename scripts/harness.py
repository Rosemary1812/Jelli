"""Run isolated desktop scenarios or the optional frontend-only preview."""
import argparse
import json
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'app'


def main():
    catalog = json.loads((APP / 'scene-descriptions.json').read_text())
    cli, action, *args = sys.argv[1:]
    parser = argparse.ArgumentParser(prog=f'./scripts/dev {action}')
    parser.add_argument('--preview', action='store_true', help='仅使用旧版前端示例数据，不启动 Rust')
    if action == 'harness':
        parser.add_argument('--list', action='store_true')
        parser.add_argument('--headless', action='store_true', help='兼容旧命令，测试壳始终离屏运行')
        parser.add_argument('scene', nargs='?', default='会话')
    else:
        parser.add_argument('--headless', action='store_true', help='只检查场景，不输出图片')
        parser.add_argument('scenes', nargs='*')
    args = parser.parse_args(args)
    if action == 'harness' and args.list:
        for name, description in catalog.items():
            print(f'{name}\t{description}')
        return
    selected = [args.scene] if action == 'harness' else list(dict.fromkeys(args.scenes or catalog))
    for name in selected:
        if name not in catalog:
            parser.error(f'未知场景：{name}；请运行 ./scripts/dev harness --list')

    with tempfile.TemporaryDirectory(prefix='jelli-harness-') as temp:
        capture = action == 'shots' and sys.platform == 'darwin' and not args.headless
        if not args.preview:
            from harness_live import run
            run(cli, action, selected, args.headless, temp)
            if action == 'harness':
                return
        else:
            project = Path(temp) / 'app'
            shutil.copytree(APP, project, ignore=shutil.ignore_patterns('.nsh', 'native', 'target', 'node_modules'))
            manifest = json.loads((project / 'nsh.json').read_text())
            del manifest['rust']
            for capability in ('clipboard', 'picker', 'openUrl', 'audio'):
                manifest['capabilities'].pop(capability, None)
            manifest.update(id='local.jelli.harness', name='Jelli · 模拟数据')
            (project / 'nsh.json').write_text(json.dumps(manifest))
            options = dict(scene=selected[0], selected=selected, output=temp if capture else '')
            (project / 'harness-options.json').write_text(json.dumps(options))
            if action == 'harness':
                subprocess.run([ROOT / 'scripts/nsh-isolated', cli, 'run', project / 'Harness.tsx', '--target', 'macos'], check=True)
                return
            flags = ['--target', 'macos'] if capture else []
            subprocess.run([ROOT / 'scripts/nsh-isolated', cli, 'test', project / 'Shots.test.tsx', *flags], check=True)
        if not capture:
            print('无界面检查完成，未生成截图。')
            return
        files = [Path(temp) / f'{name}-{theme}.png' for name in selected for theme in ('light', 'dark')]
        subprocess.run(['swift', ROOT / 'scripts/check-harness-images.swift', *files], check=True)
        out = ROOT / '.local/harness-shots'
        out.mkdir(parents=True, exist_ok=True)
        for image in files:
            print(shutil.copy(image, out))


if __name__ == '__main__':
    def interrupt(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupt)
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
