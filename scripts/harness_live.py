"""Run the desktop entry point with disposable storage and a real coordinator."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import time
import uuid

from harness_build import ROOT, DAEMON, artifacts


def stop(proc):
    if proc is not None and proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


@contextmanager
def backend(folder, daemon):
    home = folder / 'workspace'
    home.mkdir(mode=0o700)
    clean = {k: v for k, v in os.environ.items() if not k.startswith(('JELLI_', 'PERSONAL_', 'TIDEPOOL_'))}
    env = dict(clean, PYTHONDONTWRITEBYTECODE='1', HOME=str(folder), JELLI_HOME=str(home), PERSONAL_HOME=str(home),
               JELLI_DAEMON=str(daemon), JELLI_EXTENSION=str(ROOT / 'extensions/coordinator.mjs'))
    proc = None

    def rpc(method, **args):
        result = subprocess.run([daemon, 'rpc', method, json.dumps(args)], env=env,
                                capture_output=True, text=True, timeout=35)
        if result.returncode:
            raise ValueError(result.stderr)
        return json.loads(result.stdout)

    def close():
        # Engine peers have their own process groups. Let the daemon close
        # them before removing the temporary workspace, even on interruption.
        if proc is not None and proc.poll() is None and (home / 'endpoint.json').is_file():
            try:
                rpc('shutdown')
                rpc('daemon_exit')
                proc.wait(timeout=3)
            except (ValueError, subprocess.TimeoutExpired):
                pass
        stop(proc)

    def restart(callback):
        nonlocal proc
        close()
        endpoint = home / 'endpoint.json'
        endpoint.unlink(missing_ok=True)
        callback()
        proc = subprocess.Popen([daemon], env=env, start_new_session=True)
        deadline = time.monotonic() + 10
        while not endpoint.exists():
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError('Jelli test daemon did not start')
            time.sleep(.025)

    rpc.restart = restart
    rpc.env = env
    try:
        restart(lambda: None)
        yield rpc
    finally:
        close()


def project_at(folder):
    """Keep App.tsx unchanged. Resolve its import from the prelinked NSH runtime."""
    project = folder / 'app'
    source = ROOT / 'app'
    shutil.copytree(source, project, ignore=shutil.ignore_patterns('.nsh', 'native', 'target', 'node_modules'))
    manifest = json.loads((source / 'nsh.json').read_text())
    del manifest['rust']
    for capability in ('clipboard', 'picker', 'openUrl', 'audio'):
        manifest['capabilities'].pop(capability, None)
    manifest.update(id='local.jelli.harness.' + uuid.uuid4().hex, name='Jelli · 示例引擎')
    (project / 'nsh.json').write_text(json.dumps(manifest))
    bridge = project / 'node_modules/jelli/native.ts'
    bridge.parent.mkdir(parents=True)
    bridge.write_text('import { nativeModule } from "nsh";\nexport const { Jelli } = nativeModule("jelli/native");\n')
    return project


def selector(scene, state):
    from harness_fixtures import TASKS, creation_cards
    if scene == "创建助手":
        return 'id:created-agent-' + creation_cards(state)["study"]
    if scene in ("事项记录", "事项进度"):
        return 'id:task-card-' + state["tasks"][0]["id"]
    if scene in TASKS:
        labels = {"任务委派": "需要你确认", "执行中": "正在处理", "已完成": "已完成",
                  "执行失败": "执行失败", "已停止": "已停止"}
        return f'id:task-card-{state["tasks"][0]["id"]} >> {labels[scene]}'
    return {
        "定时任务": "id:avatar",
        "单个审批": "允许一次", "三个审批": "text:1 / 3", "超长命令": "text:/站点-48/",
        "审批断线": "id:reconnect", "会话": "text:/18.6/", "未读消息": "text:/18.6/", "正在思考": "id:stop",
        "正在回复": "text:/已整理好/", "正在等待": "id:waiting-avatar", "文件": "水温汇总.pdf",
        "交互页面": "id:ui-open-demo-page", "请示频道": "id:channel-entry", "会话恢复": "id:cancel-writer-wait",
        "跨会话审批": "id:corner-pending-" + state["main_agent_id"], "消息重试": "id:retry-question",
    }[scene]


def sync_ui(project, previous):
    source = ROOT / 'app'
    current = {}
    for root, dirs, files in os.walk(source):
        dirs[:] = [d for d in dirs if d not in ('.nsh', 'native', 'target', 'node_modules')]
        for name in files:
            path = Path(root) / name
            relative = path.relative_to(source)
            if str(relative) == 'nsh.json':
                continue
            current[relative] = path.stat().st_mtime_ns
            if previous is not None and previous.get(relative) != current[relative]:
                (project / relative).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, project / relative)
    if previous is not None:
        for removed in previous.keys() - current.keys():
            (project / removed).unlink(missing_ok=True)
    return current


def drive(command, env, project, scene, interactive, rpc):
    # Observe real native requests. After startup probe + first desktop page,
    # break only this client's RPC discovery and let its normal retry recover.
    home = Path(env['JELLI_HOME'])
    log = home / 'diagnostics/interaction.jsonl'
    endpoint = home / 'endpoint.json'
    saved = home / 'offline.json'
    visits = 0
    disconnected = set()
    restore = 0
    previous = sync_ui(project, None) if interactive else None
    proc = subprocess.Popen(command, env=env, start_new_session=True)
    try:
        while proc.poll() is None:
            if interactive:
                try:
                    previous = sync_ui(project, previous)
                except FileNotFoundError:
                    # Editors may atomically replace a source between stat and copy.
                    pass
            if scene == '未读消息' and log.exists():
                switches = sum('"stage":"state"' in line and '"detail":"agent"' in line
                               for line in log.read_text().splitlines())
                # Each theme makes two round trips. Inject only on the first departure.
                if switches > visits * 4:
                    visits += 1
                    for shore in ("北岸", "南岸"):
                        rpc("chat", id=str(uuid.uuid4()), text=shore + "呢？", sendMode="queue")
            if scene == '审批断线' and log.exists():
                if saved.exists():
                    # A second startup refresh can follow a failed poll immediately.
                    # Keep discovery offline across one full five-second long poll.
                    if time.monotonic() >= restore:
                        saved.rename(endpoint)
                else:
                    counts = {}
                    for line in log.read_text().splitlines():
                        if '"stage":"done"' in line and '"detail":"snapshot"' in line and line.endswith('}'):
                            pid = json.loads(line)['pid']
                            counts[pid] = counts.get(pid, 0) + 1
                            if counts[pid] == 2 and pid not in disconnected:
                                endpoint.rename(saved)
                                disconnected.add(pid)
                                restore = time.monotonic() + 6.5
                                break
            time.sleep(.1 if scene == '审批断线' else .3)
        if proc.returncode:
            raise subprocess.CalledProcessError(proc.returncode, command)
    finally:
        stop(proc)
        if saved.exists() and not endpoint.exists():
            saved.rename(endpoint)


def run(cli, action, selected, headless, temp):
    from harness_scenes import prepare
    from harness_fixtures import creation_cards
    pair = artifacts(cli)
    for index, scene in enumerate(selected):
        print('Jelli ·', scene, flush=True)
        folder = Path(temp) / f'session-{index}'
        folder.mkdir()
        with backend(folder, pair / DAEMON) as rpc:
            prepare(folder / 'workspace', scene, rpc)
            project = project_at(folder)
            env = dict(rpc.env, NSH_RUNTIME=str(pair))
            if action == 'harness':
                env.setdefault('NSH_CACHE', str(Path.home() / 'Library/Caches/nsh'))
                command = [ROOT / 'scripts/nsh-isolated', cli, 'run', project / 'App.tsx', '--target', 'macos', '--auto-reload']
            else:
                test = project / ('Unread.test.tsx' if scene == '未读消息' else 'HarnessLive.test.tsx')
                shutil.copyfile(ROOT / 'scripts' / test.name, test)
                state = rpc('snapshot')
                options = dict(scene=scene, main=state["main_agent_id"], selector=selector(scene, state),
                               creation=creation_cards(state) if scene == "创建助手" else None,
                               output='' if headless else str(Path(temp) / scene))
                (project / 'live-options.json').write_text(json.dumps(options))
                command = [ROOT / 'scripts/nsh-isolated', cli, 'test', test, '--target', 'macos']
            drive(command, env, project, scene, action == 'harness', rpc)
