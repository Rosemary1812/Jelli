"""ACP v1 stdio client for one Tidepool turn."""
import json
import os
from pathlib import Path
import shutil
import sys
import time


PRESETS = {
    'devin': ['devin', 'acp'],
    'cursor': ['cursor-agent', 'acp'],
    'opencode': ['opencode', 'acp'],
    'gemini': ['gemini', '--acp'],
    'copilot': ['copilot', '--acp'],
    'kimi': ['kimi', 'acp'],
    'qwen': ['qwen', '--acp'],
    'dsh': ['dsh', '--profile', 'acp'],
    'grok': ['grok', '--no-auto-update', 'agent', '--no-leader', 'stdio'],
    'goose': ['goose', 'acp'],
    'antigravity': ['agy', 'acp'],
    'kiro': ['kiro-cli', 'acp'],
    'amp': ['amp-acp'],
    'qoder': ['qoder', '--acp'],
}


def command(kernel):
    if kernel == 'custom':
        return [os.environ['PERSONAL_ACP_COMMAND'], *json.loads(os.environ['PERSONAL_ACP_ARGS'])]
    program, *args = PRESETS[kernel]
    override = os.environ.get('PERSONAL_' + kernel.upper())
    if not override and not shutil.which(program):
        if kernel == 'antigravity' and shutil.which('agy_acp_server'):
            return ['agy_acp_server']
        if kernel == 'kiro' and shutil.which('kiro'):
            return ['kiro', 'acp']
        if kernel == 'antigravity' and shutil.which('agy_acp_server.par'):
            return ['agy_acp_server.par']
    return [override or program, *args]


class AuthRequired(RuntimeError):
    """The agent rejected a request before starting the session."""


class AcpTurn:
    def __init__(self, adapter):
        self.adapter = adapter
        self.session = None
        self.tools = {}
        self.sequence = 0
        self.auth = []
        self.effective_permission = None

    def send(self, **rpc):
        self.adapter.send(jsonrpc='2.0', **rpc)

    def permission(self, rid, params):
        tool = params['toolCall']
        detail = {**self.tools.get(tool['toolCallId'], {}), **tool}
        options = params['options']
        once = [o for o in options if o['kind'] == 'allow_once']
        reject = next((o for o in options if o['kind'] == 'reject_once'), None)
        def answer(allowed):
            selected = once[0] if allowed and len(once) == 1 else reject
            choice = selected['optionId'] if selected else None
            outcome = ({'outcome': 'selected', 'optionId': choice} if choice is not None
                       else {'outcome': 'cancelled'})
            self.send(id=rid, result={'outcome': outcome})
        if self.adapter.cancelled or len(once) != 1:
            answer(False)
        else:
            is_question = (self.adapter.kernel == 'antigravity'
                           and tool['toolCallId'].startswith('interaction_'))
            if self.effective_permission == 'full' and not is_question:
                answer(True)
                return
            self.adapter.approval('ACP 工具授权', {**detail, 'option': once[0]['name']}, answer)

    def request(self, method, params):
        self.sequence += 1
        self.send(id=self.sequence, method=method, params=params)
        prompting = method == 'session/prompt'
        if prompting:
            self.adapter.turn_started()
        deadline = None if prompting else time.monotonic() + 60
        while True:
            rpc = self.adapter.receive(deadline)
            if rpc is None:
                if prompting:
                    self.send(method='session/cancel', params={'sessionId': self.session})
                    continue
                raise InterruptedError('已停止连接')
            rid, incoming = rpc.get('id'), rpc.get('method')
            data = rpc.get('params', {})
            if incoming == 'session/request_permission' and rid is not None and data.get('sessionId') == self.session and prompting:
                self.permission(rid, data)
            elif incoming and rid is not None:
                self.send(id=rid, error={'code': -32601, 'message': 'Unsupported client request'})
            elif incoming == 'session/update' and prompting and data.get('sessionId') == self.session:
                update = data['update']
                if update['sessionUpdate'] in ('tool_call', 'tool_call_update'):
                    self.tools.setdefault(update['toolCallId'], {}).update(update)
                    continue
                content = update.get('content') or {}
                if update['sessionUpdate'] == 'agent_message_chunk' and content.get('type') == 'text':
                    self.adapter.delta(content['text'])
            elif not incoming and rid == self.sequence:
                if 'error' in rpc:
                    err = rpc['error']
                    message = str(err.get('message', err))
                    if err.get('code') == -32000:
                        raise AuthRequired(message + '；请在终端登录 ' + self.adapter.binary + '。' + ' / '.join(self.auth))
                    raise RuntimeError(message)
                return rpc['result']

    def initialize(self):
        init = self.request('initialize', {'protocolVersion': 1, 'clientCapabilities': {},
                                          'clientInfo': {'name': 'tidepool', 'version': '1'}})
        if init.get('protocolVersion') != 1:
            raise ValueError('需要 ACP v1')
        self.auth = [a.get('name', a['id']) for a in init.get('authMethods', [])]
        return init

    def open_session(self, method, config, init):
        try:
            info = self.request(method, config)
        except AuthRequired:
            # Only retry session setup with an explicitly advertised cached login.
            auth = next((a['id'] for a in init.get('authMethods', []) if a['id'] == 'cached_token'), None)
            if not auth:
                raise
            self.request('authenticate', {'methodId': auth})
            info = self.request(method, config)
        return info

    def configure_permission(self, info, session):
        wanted = self.adapter.permission_mode
        native_modes = {
            'opencode': ('tidepool-supervised', None, 'build'),
            'goose': ('approve', 'smart_approve', 'auto'),
            'kimi': ('default', 'yolo', 'auto'),
            'devin': ('ask', 'smart', 'bypass'),
            'copilot': ('off', 'auto', 'on'),
            'qwen': ('default', 'auto', 'yolo'),
            'antigravity': ('default', 'auto', 'default'),
            'gemini': ('default', None, 'yolo'),
            'qoder': ('default', 'auto', 'bypass_permissions'),
            # Amp Neo's default permits tools without prompting unless its
            # permissions plugin is configured. Only bypass has stable semantics.
            'amp': (None, None, 'bypass'),
        }
        if self.adapter.kernel == 'amp' and any(
                o['id'] == 'execution-environment' and o.get('currentValue') == 'orb'
                for o in info.get('configOptions', [])):
            raise ValueError('Amp Orb 在远端项目控制权限，水族馆无法确认本轮权限')
        if self.adapter.kernel == 'dsh':
            self.effective_permission = 'full' if wanted == 'full' else 'ask'
            self.adapter.report_permission(self.effective_permission,
                'DSH 完全访问' if wanted == 'full' else 'DSH 只读，扩大权限需要确认')
            return
        if self.adapter.kernel == 'grok':
            self.effective_permission = wanted
            self.adapter.report_permission(wanted, '已设置 Grok 启动权限')
            return
        aliases = {'ask': ('manual', 'ask'), 'auto': (), 'full': ('full-access', 'bypassPermissions', 'yolo')}
        if self.adapter.kernel in native_modes:
            ask, automatic, full = native_modes[self.adapter.kernel]
            aliases = {'ask': (ask,) if ask else (), 'auto': (automatic,) if automatic else (), 'full': (full,) if full else ()}
        # ACP has no standard permission-mode IDs. Only use a mode selector
        # offering recognizable permission choices, never a model selector.
        selectors = []
        for option in info.get('configOptions', []):
            category = option.get('category')
            if category and category not in ('mode', 'permission', 'permissions'):
                continue
            if not category and option['id'] not in (
                    'mode', 'permission', 'permission_mode', 'permissionMode', 'approval_mode'):
                continue
            choices = [choice.get('value') for group in option.get('options', [])
                       for choice in group.get('options', [group])]
            selectors.append((option['id'], choices))
        modes = info.get('modes') or {}
        selectors.append((None, [m['id'] for m in modes.get('availableModes', [])]))
        for effective in ([wanted, 'ask'] if wanted == 'auto' else [wanted]):
            for config_id, choices in selectors:
                if self.adapter.kernel == 'kimi' and effective == 'auto' and 'auto' not in choices:
                    # Older Python Kimi labels unconditional approval "yolo".
                    continue
                target = next((v for v in aliases[effective] if v in choices), None)
                if target is None:
                    continue
                if config_id is None:
                    self.request('session/set_mode', {'sessionId': session, 'modeId': target})
                else:
                    result = self.request('session/set_config_option', {
                        'sessionId': session, 'configId': config_id, 'value': target})
                    if not any(o['id'] == config_id and o.get('currentValue') == target
                               for o in result.get('configOptions', [])):
                        raise ValueError('内核未确认所选权限，本轮未发送')
                detail = '此内核没有自动审批，本轮需要确认' if effective != wanted else ''
                if self.adapter.kernel == 'antigravity' and effective == 'full':
                    detail = ('已请求 Antigravity 完全访问，组织策略仍有效' if 'acp' in self.adapter.args
                              else '自动批准内核发来的一次性请求，内核自身的限制仍有效')
                if self.adapter.kernel == 'devin' and target == 'ask':
                    detail = 'Devin 的询问模式仅回答问题，不修改代码'
                self.effective_permission = effective
                self.adapter.report_permission(effective, detail)
                return
        if self.adapter.kernel in ('kiro', 'cursor') and wanted != 'full':
            self.effective_permission = 'ask'
            self.adapter.report_permission('ask', '此内核按自身规则执行，发给水族馆的授权请求逐次询问')
            return
        if wanted == 'full':
            self.effective_permission = 'full'
            self.adapter.report_permission('full', '自动批准内核发来的一次性请求，内核自身的限制仍有效')
            return
        raise ValueError('当前 ACP 内核未提供可确认的受限权限模式，本轮未发送')

    def select_model(self, info, session, model):
        if model:
            option = next((o for o in info.get('configOptions', []) if o.get('category') == 'model' or o['id'] == 'model'), None)
            if option:
                self.request('session/set_config_option', {'sessionId': session, 'configId': option['id'], 'value': model})
            elif info.get('models'):
                self.request('session/set_model', {'sessionId': session, 'modelId': model})
            else:
                raise ValueError('此会话未提供模型选择，请清空模型 ID 使用 CLI 默认值')

    def run(self, message, system, address):
        adapter = self.adapter
        args = adapter.args
        if adapter.kernel == 'grok':
            native = {'ask': 'default', 'auto': 'auto', 'full': 'bypassPermissions'}[adapter.permission_mode]
            args = ['--permission-mode', native, *args]
        if adapter.kernel == 'antigravity' and adapter.permission_mode == 'full' and 'acp' in args:
            args = [*args, '--dangerously-skip-permissions']
        adapter.start(args)
        init = self.initialize()
        config = {'cwd': os.getcwd(), 'mcpServers': [{
            'name': 'tidepool', 'command': sys.executable, 'args': [
                str(Path(__file__).with_name('workspace_tools.py').resolve()), address], 'env': []}]}
        state = json.loads(adapter.state.read_text()) if adapter.state.exists() else {}
        session = state.get('session')
        posture_changed = state.get('permission_mode') != adapter.permission_mode
        if adapter.kernel == 'opencode' and adapter.permission_mode == 'full' and posture_changed:
            # The restricted process supplied a dedicated agent; it is absent
            # from a fresh unrestricted process's config.
            session = None
        if adapter.kernel in ('dsh', 'goose') and posture_changed:
            # These peers can restore a session's posture ahead of its process default.
            session = None
        capabilities = init.get('agentCapabilities', {})
        if session and capabilities.get('loadSession') is True:
            config['sessionId'] = session
            method = 'session/load'
        elif session and isinstance((capabilities.get('sessionCapabilities') or {}).get('resume'), dict):
            config['sessionId'] = session
            method = 'session/resume'
        else:
            method = 'session/new'
            if state:
                system += '\n原内核无法恢复会话。以下是近期已完成的对话，仅作为背景：\n' + state.get('history', '')
        info = self.open_session(method, config, init)
        if method == 'session/new':
            session = info['sessionId']
        self.session = session
        history = state.get('history', '')
        adapter.save(session, history=history, permission_mode=adapter.permission_mode)
        self.select_model(info, session, os.environ.get('PERSONAL_ACP_MODEL'))
        self.configure_permission(info, session)
        result = self.request('session/prompt', {'sessionId': session, 'prompt': [
            {'type': 'text', 'text': system}, {'type': 'text', 'text': message}]})
        if 'usage' in result:
            # ACP v1 peers disagree whether a resumed session reports this turn or its lifetime.
            scope = 'turn' if method == 'session/new' else 'unconfirmed'
            adapter.report_token_usage(result['usage'], scope)
        reason = result.get('stopReason')
        if reason == 'cancelled':
            adapter.cancelled = True
        elif reason != 'end_turn':
            raise RuntimeError('ACP 回合未完成：' + str(reason))
        else:
            adapter.save(session, permission_mode=adapter.permission_mode, history=(history + '\n用户：' + message + '\n助手：' + adapter.text)[-16000:])
