"""Discover local executables or handshake with one selected engine without prompting it."""
from contextlib import contextmanager
import json
import os
import shutil
import signal
import subprocess
import sys

import acp


def command(kernel, settings):
    if kernel in ('codex', 'pi'):
        return [settings[kernel + '_path']]
    if kernel == 'claude':
        return [os.environ.get('PERSONAL_CLAUDE') or 'claude']
    if kernel == 'custom':
        return [settings['acp_command'], *settings['acp_args']]
    return acp.command(kernel)


ENGINE_NAMES = {
    'codex': 'Codex', 'claude': 'Claude Code', 'pi': 'Pi', 'devin': 'Devin', 'cursor': 'Cursor',
    'opencode': 'OpenCode', 'gemini': 'Gemini CLI', 'copilot': 'GitHub Copilot', 'kimi': 'Kimi CLI',
    'qwen': 'Qwen Code', 'dsh': 'DeepSeek Harness', 'grok': 'Grok', 'goose': 'Goose',
    'antigravity': 'Antigravity', 'kiro': 'Kiro', 'amp': 'Amp', 'qoder': 'Qoder',
}


def inventory(settings, profiles):
    rows = []
    for kernel in ('codex', 'claude', 'pi', *acp.PRESETS):
        program, *args = command(kernel, settings)
        rows.append(dict(id=kernel, kernel=kernel, name=ENGINE_NAMES[kernel], command=program, args=args, model=''))
    rows.extend(dict(profile, kernel='custom') for profile in profiles)
    for row in rows:
        path = shutil.which(row['command'])
        row.update(detected=bool(path), path=path or '')
    return rows


class Transport:
    def __init__(self, process, binary):
        self.process = process
        self.binary = binary

    def send(self, **message):
        self.process.stdin.write(json.dumps(message) + '\n')
        self.process.stdin.flush()

    def receive(self, deadline=None):
        line = self.process.stdout.readline()
        if not line:
            raise ValueError(f'{self.binary} 已退出，请检查启动参数和登录状态')
        return json.loads(line)

    def response(self, request_id):
        while True:
            response = self.receive()
            if response.get('id') == request_id:
                return response

    def result(self, request_id):
        response = self.response(request_id)
        if 'error' in response:
            raise ValueError(str(response['error'].get('message', '连接请求失败')))
        return response['result']

    def pi_state(self, command):
        self.send(type=command, id=command)
        response = self.response(command)
        if response.get('type') != 'response' or not response.get('success'):
            raise ValueError('Pi 未就绪，请检查本地模型配置')
        return response['data']


@contextmanager
def running(argv):
    env = {**{k: v for k, v in os.environ.items() if not k.startswith('PERSONAL_')}, 'TIDEPOOL_ENGINE': '1'}
    proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, text=True, start_new_session=True, env=env)
    try:
        yield Transport(proc, argv[0])
    finally:
        # The disposable handshake may launch helper processes in its own group.
        # End that group even if its leader has already exited.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except PermissionError:
            # Darwin can return EPERM for a group whose only member is a zombie.
            # stdout may close just before waitpid can reap a Darwin child.
            try:
                proc.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                proc.kill()
        proc.wait()
        proc.stdin.close()
        proc.stdout.close()


def model_option(identifier, label, provider='', efforts=()):
    return dict(id=identifier, label=label or identifier, provider=provider, efforts=list(efforts))


def codex_models(cli):
    models, seen = [], set()
    cursor = None
    while True:
        cli.send(id=3, method='model/list', params={'cursor': cursor})
        response = cli.response(3)
        if 'error' in response:
            if response['error'].get('code') == -32601:
                return []
            raise ValueError(response['error'].get('message', '无法获取 Codex 模型'))
        page = response['result']
        for item in page['data']:
            if not item.get('hidden') and item.get('model'):
                efforts = [e['reasoningEffort'] for e in item.get('supportedReasoningEfforts', [])]
                models.append(model_option(item['model'], item.get('displayName'), efforts=efforts))
        cursor = page.get('nextCursor')
        if not cursor:
            return models
        if cursor in seen:
            raise ValueError('Codex 返回重复的模型分页')
        seen.add(cursor)


def acp_models(info):
    option = next((o for o in info.get('configOptions', [])
                   if o.get('category') == 'model' or o.get('id') == 'model'), None)
    if option:
        choices = [choice for group in option.get('options', []) for choice in group.get('options', [group])]
        return [model_option(c['value'], c.get('name')) for c in choices if c.get('value')]
    return [model_option(m['modelId'], m.get('name'))
            for m in (info.get('models') or {}).get('availableModels', []) if m.get('modelId')]


def probe(settings, list_models=False):
    models = []
    kernel = settings['kernel']
    argv = command(kernel, settings)
    if not shutil.which(argv[0]):
        raise ValueError(f'找不到 {argv[0]}，请安装本地 Agent 或检查可执行文件路径')
    if kernel == 'codex':
        with running([*argv, 'app-server']) as cli:
            cli.send(id=1, method='initialize', params={'clientInfo': {'name': 'tidepool', 'version': '1'}})
            cli.result(1)
            cli.send(method='initialized', params={})
            cli.send(id=2, method='account/read', params={'refreshToken': False})
            account = cli.result(2)
            if account.get('account') is None and account.get('requiresOpenaiAuth') is not False:
                raise ValueError('请先在终端运行 codex login，然后重新连接')
            if list_models or settings.get('codex_model'):
                models = codex_models(cli)
    elif kernel == 'claude':
        with running([*argv, 'auth', 'status', '--json']) as cli:
            if json.load(cli.process.stdout).get('loggedIn') is not True:
                raise ValueError('请先在终端运行 claude auth login，然后重新连接')
    elif kernel == 'pi':
        args = ['--mode', 'rpc', '--no-extensions', '--no-skills', '--no-mcp',
                '--no-context-files', '--no-builtin-tools', '--no-prompt-templates',
                '--no-themes', '--offline', '--no-session']
        if settings['provider'] and settings['model']:
            args += ['--provider', settings['provider'], '--model', settings['model']]
        with running([*argv, *args]) as cli:
            selected = cli.pi_state('get_state').get('model') or {}
            available = cli.pi_state('get_available_models').get('models', [])
            if not selected.get('id') or not any(
                m.get('id') == selected['id'] and m.get('provider') == selected.get('provider')
                for m in available
            ):
                raise ValueError('Pi 未就绪，请先在终端配置可用的模型和登录')
            levels = []
            if selected.get('reasoning') and settings.get('model'):
                # Older Pi versions do not advertise reasoning-level capabilities.
                cli.send(type='get_available_thinking_levels', id='levels')
                reply = cli.response('levels')
                if reply.get('success'):
                    levels = reply['data']['levels']
            models = [model_option(m['id'], m.get('name'), m.get('provider', ''),
                                   levels if (m.get('provider'), m['id']) == (selected.get('provider'), selected['id']) else [])
                      for m in available if m.get('id')]
            if settings.get('model') and (selected.get('provider'), selected['id']) != (
                settings.get('provider'), settings['model']
            ):
                raise ValueError('Pi 未使用所选模型')
    else:
        with running(argv) as cli:
            turn = acp.AcpTurn(cli)
            init = turn.initialize()
            info = turn.open_session('session/new', {'cwd': os.getcwd(), 'mcpServers': []}, init)
            session = info.get('sessionId')
            if not session:
                raise ValueError('ACP 未返回会话编号')
            models = acp_models(info)
            if not list_models:
                requested = settings.get('acp_model')
                if requested and models and not any(m['id'] == requested for m in models):
                    raise ValueError('所选 ACP 模型已不可用，请重新选择')
                turn.select_model(info, session, requested)
    if not list_models:
        identifier = (settings.get('model') if kernel == 'pi' else
                      settings.get('codex_model') if kernel == 'codex' else None)
        picked = next((m for m in models if m['id'] == identifier and
                       (kernel != 'pi' or m['provider'] == settings.get('provider'))), None)
        if identifier and not picked:
            raise ValueError('所选模型已不可用，请重新选择')
        if settings.get('thinking_effort') and (not picked or settings['thinking_effort'] not in picked['efforts']):
            raise ValueError('此模型不支持所选思考强度')
    return models


def timed_out(*_):
    raise TimeoutError('本地 Agent 连接超时，请检查它能否在终端启动后重试')


if __name__ == '__main__':
    settings = json.load(sys.stdin)
    signal.signal(signal.SIGALRM, timed_out)
    signal.alarm(25 if settings.get("kernel") == "codex" else 8)
    try:
        if sys.argv[1] == 'discover':
            result = [k for k in ('codex', 'claude', 'pi', *acp.PRESETS)
                      if shutil.which(command(k, settings)[0])]
        elif sys.argv[1] == 'inventory':
            result = inventory(settings['settings'], settings['profiles'])
        elif sys.argv[1] == 'models':
            try:
                result = probe(settings, list_models=True)
            except TimeoutError:
                raise
            except (OSError, ValueError, RuntimeError):
                if settings['kernel'] != 'pi' or not settings.get('model'):
                    raise
                # A removed Pi model must not prevent choosing a replacement.
                result = probe(dict(settings, provider='', model=''), list_models=True)
        else:
            probe(settings)
            result = True
        print(json.dumps(result))
    except (OSError, KeyError, ValueError, RuntimeError) as exc:
        sys.exit(str(exc))
    finally:
        signal.alarm(0)
