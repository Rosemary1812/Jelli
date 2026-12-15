#!/usr/bin/env python3
"""Translate a single Pi-style coordinator turn to a native external agent."""
from contextlib import contextmanager
import json
import hashlib
import os
from pathlib import Path
import queue
import shutil
import signal
import socketserver
import subprocess
import sys
import tempfile
import threading
import uuid
import time

import acp

from workspace_tools import BridgeRequest, instructions, invoke, schema

OUTPUT_LOCK = threading.Lock()


def emit(kind, **fields):
    with OUTPUT_LOCK:
        print(json.dumps(dict(type=kind, **fields), ensure_ascii=False), flush=True)


def activity(name):
    emit('tool_execution_start', toolName=name)


def pipe_reader(stream, events, source):
    try:
        for line in stream:
            events.put((source, json.loads(line)))
    except (ValueError, OSError) as exc:
        events.put(('failure', str(exc)))
    finally:
        events.put((source, None))


@contextmanager
def workspace_bridge():
    # The engine gets this per-turn socket, never the daemon capability.
    with tempfile.TemporaryDirectory(prefix='tidepool-', dir='/tmp') as tmp:
        address = tmp + '/mcp'
        with socketserver.ThreadingUnixStreamServer(address, BridgeRequest) as bridge:
            bridge.activity = activity
            threading.Thread(target=bridge.serve_forever, daemon=True).start()
            try:
                yield address
            finally:
                bridge.shutdown()


class LostConnection(Exception):
    """The native engine disappeared before reporting a final outcome."""


class Adapter:
    def __init__(self):
        self.kernel = os.environ['PERSONAL_KERNEL']
        self.permission_mode = os.environ.get('PERSONAL_PERMISSION_MODE', 'ask')
        if self.permission_mode not in ('ask', 'auto', 'full'):
            raise ValueError('未知的对话权限')
        self.binary = os.environ.get('PERSONAL_' + self.kernel.upper()) or self.kernel
        if self.kernel in acp.PRESETS or self.kernel == 'custom':
            self.binary, *self.args = acp.command(self.kernel)
        directory = Path(os.environ['PERSONAL_AGENT_DIR'])
        directory.mkdir(exist_ok=True, parents=True)
        binding = str(uuid.UUID(os.environ['PERSONAL_AGENT_SESSION']))
        self.state = directory / (self.kernel + '-' + binding + '.json')
        self.binding = binding
        self.tool_schema = hashlib.sha256(json.dumps(schema(), sort_keys=True).encode()).hexdigest()
        self.events = queue.Queue()
        self.proc = None
        self.approvals = {}
        self.cancelled = False
        self.text = ''

    def start(self, args):
        env = {**{k: v for k, v in os.environ.items() if not k.startswith('PERSONAL_')}, 'TIDEPOOL_ENGINE': '1'}
        if self.kernel == 'opencode' and self.permission_mode != 'full':
            # OpenCode 1.x exposes primary agents as ACP modes. Its own
            # permission evaluator processes this agent's last-match catch-all.
            config = json.loads(env.get('OPENCODE_CONFIG_CONTENT') or '{}')
            config.setdefault('agent', {})['tidepool-supervised'] = {
                'mode': 'primary', 'description': 'Tidepool supervised conversation',
                'permission': 'ask',
            }
            env['OPENCODE_CONFIG_CONTENT'] = json.dumps(config)
        if self.kernel == 'goose':
            env['GOOSE_MODE'] = {'ask': 'approve', 'auto': 'smart_approve', 'full': 'auto'}[self.permission_mode]
        if self.kernel == 'dsh':
            env['DSH_PERMISSION_MODE'] = 'danger-full-access' if self.permission_mode == 'full' else 'read-only'
        self.proc = subprocess.Popen([self.binary] + args, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, text=True, env=env,
                                     start_new_session=True)
        threading.Thread(target=pipe_reader, args=(self.proc.stdout, self.events, 'cli'),
                         daemon=True).start()

    def close(self):
        if self.proc:
            if self.proc.stdin:
                try:
                    self.proc.stdin.close()
                except BrokenPipeError:
                    pass
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            except PermissionError:
                # Darwin briefly reports EPERM while an exited leader is reaped.
                try:
                    self.proc.wait(timeout=0.5)
                except subprocess.TimeoutExpired:
                    self.proc.terminate()
            try:
                self.proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                os.killpg(self.proc.pid, signal.SIGKILL)
                self.proc.wait()

    def save(self, native, **fields):
        tmp = self.state.with_suffix('.tmp')
        tmp.write_text(json.dumps({'session': native, 'tool_schema': self.tool_schema, **fields}))
        tmp.replace(self.state)

    def send(self, **message):
        self.proc.stdin.write(json.dumps(message) + '\n')
        self.proc.stdin.flush()

    def report_token_usage(self, raw, scope='turn'):
        if isinstance(raw, dict):
            emit('usage_report', usage={'scope': scope, 'input': raw.get('inputTokens'), 'output': raw.get('outputTokens'),
                                        'totalTokens': raw.get('totalTokens')})

    def turn_started(self):
        emit('turn_started')

    def report_permission(self, mode, detail=''):
        emit('permission_mode', mode=mode, detail=detail)

    def approval(self, method, detail, callback):
        key = str(uuid.uuid4())
        self.approvals[key] = callback
        emit('extension_ui_request', id=key, method='confirm', title=method,
             message=method + '\n' + json.dumps(detail, ensure_ascii=False))

    def receive(self, deadline=None):
        while True:
            try:
                source, msg = self.events.get(timeout=max(0, deadline-time.monotonic()) if deadline else None)
            except queue.Empty:
                raise TimeoutError('ACP 连接超时')
            if source == 'failure':
                raise LostConnection(msg)
            if source == 'cli':
                if msg is None:
                    if deadline is not None:
                        raise RuntimeError(f'{self.binary} 在 ACP 握手或会话配置期间退出，请检查启动参数及 engine.log')
                    raise LostConnection('引擎连接中断，执行状态待核查')
                return msg
            if msg is None:
                raise SystemExit(0)
            if msg.get('type') == 'abort':
                self.cancelled = True
                return None
            if msg.get('type') == 'extension_ui_response':
                cb = self.approvals.pop(msg.get('id'), None)
                if cb:
                    cb(msg.get('confirmed') is True and not msg.get('cancelled'))

    def delta(self, chunk):
        self.text += chunk
        emit('message_update', assistantMessageEvent={'type': 'text_delta', 'delta': chunk})

    def codex(self, message, system):
        policy, reviewer, sandbox, expected_sandbox = {
            'ask': ('on-request', 'user', 'read-only', 'readOnly'),
            'auto': ('on-request', 'auto_review', 'workspace-write', 'workspaceWrite'),
            'full': ('never', 'user', 'danger-full-access', 'dangerFullAccess'),
        }[self.permission_mode]
        self.start(['app-server'])
        params = {'clientInfo': {'name': 'personal_workspace', 'version': '1'},
                  'capabilities': {'experimentalApi': True}}
        self.send(id='init', method='initialize', params=params)
        thread = None
        turn_id = None
        turn_requested = False
        reported_total = None
        while True:
            rpc = self.receive()
            if rpc is None:
                if turn_id:
                    self.send(id='interrupt', method='turn/interrupt',
                              params={'threadId':thread, 'turnId':turn_id})
                elif not turn_requested:
                    return
                continue
            method, rid, p = rpc.get('method'), rpc.get('id'), rpc.get('params', {})
            if method is None and 'error' in rpc:
                raise RuntimeError(str(rpc['error'].get('message', rpc['error'])))
            if method is None and rid == 'init':
                self.send(method='initialized', params={})
                options = {'cwd': os.getcwd(), 'approvalPolicy': policy,
                           'approvalsReviewer': reviewer, 'sandbox': sandbox,
                           'developerInstructions': system}
                if os.environ.get('PERSONAL_CODEX_MODEL'):
                    options['model'] = os.environ['PERSONAL_CODEX_MODEL']
                saved = json.loads(self.state.read_text()) if self.state.exists() else {}
                if saved.get('tool_schema') == self.tool_schema:
                    options['threadId'] = saved['session']
                    reported_total = saved.get('reported_total')
                    self.send(id='thread', method='thread/resume', params=options)
                else:
                    options['dynamicTools'] = [dict(tool, type='function') for tool in schema()]
                    self.send(id='thread', method='thread/start', params=options)
            elif method is None and rid == 'thread':
                result = rpc['result']
                actual_reviewer = result.get('approvalsReviewer', 'user')
                if actual_reviewer == 'guardian_subagent':
                    actual_reviewer = 'auto_review'
                if (result.get('approvalPolicy') != policy or actual_reviewer != reviewer
                        or result.get('sandbox', {}).get('type') != expected_sandbox):
                    raise RuntimeError('Codex 返回的实际权限与所选模式不符，本轮未发送')
                self.report_permission(self.permission_mode)
                thread = result['thread']['id']
                self.save(thread, reported_total=reported_total)
                turn_requested = True
                turn = {'threadId': thread, 'input': [{'type': 'text', 'text': message}]}
                if os.environ.get('PERSONAL_THINKING_EFFORT'):
                    turn['effort'] = os.environ['PERSONAL_THINKING_EFFORT']
                self.send(id='turn', method='turn/start', params=turn)
            elif method is None and rid == 'turn':
                turn_id = rpc['result']['turn']['id']
                self.turn_started()
                if self.cancelled:
                    self.send(id='interrupt', method='turn/interrupt',
                              params={'threadId':thread, 'turnId':turn_id})
            elif method == 'item/tool/call':
                try:
                    activity(p['tool'])
                    content, ok = invoke(p['tool'], p['arguments']), True
                except Exception as exc:
                    content, ok = str(exc), False
                self.send(id=rid, result={'success': ok, 'contentItems': [
                    {'type': 'inputText', 'text': content}]})
            elif method in ('item/commandExecution/requestApproval', 'item/fileChange/requestApproval'):
                self.approval(method, p, lambda accept, i=rid: self.send(
                    id=i, result={'decision': 'accept' if accept else 'decline'}))
            elif method == 'item/permissions/requestApproval':
                requested = {k: v for k, v in p['permissions'].items() if v is not None}
                def grant(accepted, i=rid, permissions=requested):
                    self.send(id=i, result={'permissions': permissions if accepted else {}, 'scope': 'turn'})
                self.approval('Codex 请求本轮权限', p, grant)
            elif rid is not None and method:
                self.send(id=rid, error={'code': -32601, 'message': 'Unsupported Tidepool request'})
            elif method == 'item/agentMessage/delta':
                self.delta(p['delta'])
            elif method == 'item/completed' and p['item']['type'] == 'agentMessage':
                self.text = p['item']['text']
            elif method == 'thread/tokenUsage/updated' and turn_id and p.get('turnId') == turn_id and p.get('threadId') == thread:
                usage = p.get('tokenUsage') or {}
                cumulative = usage.get('total')
                if cumulative is not None and cumulative != reported_total:
                    self.report_token_usage(usage.get('last'))
                    reported_total = cumulative
                    self.save(thread, reported_total=cumulative)
            elif method == 'turn/completed':
                turn = p['turn']
                self.cancelled = turn['status'] == 'interrupted'
                if turn['status'] == 'interrupted':
                    return
                if turn['status'] != 'completed':
                    raise RuntimeError(str(turn.get('error') or turn['status']))
                return

    def claude(self, message, system):
        with workspace_bridge() as address:
            mcp = {'mcpServers': {'personal': {'command': sys.executable, 'args': [
                str(Path(__file__).with_name('workspace_tools.py').resolve()), address]}}}
            prompt_file = Path(address).with_name('system-prompt.txt')
            prompt_file.write_text(system, encoding='utf-8')
            args = ['-p', '--verbose', '--input-format', 'stream-json', '--output-format',
                    'stream-json', '--include-partial-messages', '--permission-prompts', 'host',
                    '--permission-prompt-tool', 'stdio',
                    '--append-system-prompt-file', str(prompt_file), '--strict-mcp-config', '--mcp-config',
                    json.dumps(mcp), '--allowedTools',
                    ','.join('mcp__personal__' + t['name'] for t in schema())]
            native = {'ask': 'manual', 'auto': 'auto', 'full': 'bypassPermissions'}[self.permission_mode]
            args += ['--permission-mode', native]
            args += ['--resume' if self.state.exists() else '--session-id', self.binding]
            self.start(args)
            self.send(type='control_request', request_id='permission', request={
                'subtype': 'set_permission_mode', 'mode': native})
            deadline = time.monotonic() + 30
            while True:
                reply = self.receive(deadline)
                if reply is None:
                    return
                ack = reply.get('response', {})
                if reply.get('type') == 'control_response' and ack.get('request_id') == 'permission':
                    effective = (ack.get('response') or {}).get('mode')
                    if ack.get('subtype') != 'success' or not (
                            effective == native or (native == 'manual' and effective == 'default')):
                        raise RuntimeError('Claude 未确认所选权限，本轮未发送：' + str(ack.get('error') or effective))
                    break
            self.report_permission(self.permission_mode)
            self.send(type='user', session_id=self.binding,
                      message={'role': 'user', 'content': message}, parent_tool_use_id=None)
            self.turn_started()
            while True:
                msg = self.receive()
                if msg is None:
                    return
                kind = msg['type']
                if kind == 'stream_event':
                    delta = msg['event'].get('delta', {})
                    if delta.get('type') == 'text_delta':
                        self.delta(delta['text'])
                elif kind == 'control_request':
                    detail = msg['request']
                    rid = msg['request_id']
                    if detail.get('subtype') == 'can_use_tool':
                        def answer(accept, i=rid, data=detail):
                            response = ({'behavior':'allow','updatedInput':data['input']}
                                        if accept else {'behavior':'deny','message':'用户拒绝'})
                            self.send(type='control_response', response={
                                'subtype':'success','request_id':i,'response':response})
                        self.approval(detail['tool_name'], detail['input'], answer)
                    else:
                        self.send(type='control_response', response={
                            'subtype':'error', 'request_id':rid, 'error':'Unsupported request'})
                elif kind == 'assistant':
                    self.save(self.binding)
                elif kind == 'result':
                    usage = msg.get('usage')
                    if isinstance(usage, dict):
                        parts = [usage.get(k) for k in ('input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens')]
                        input_tokens = sum(parts) if all(type(n) is int and n >= 0 for n in parts) else usage.get('input_tokens')
                        output_tokens = usage.get('output_tokens')
                        total = usage.get('total_tokens')
                        if total is None and all(type(n) is int and n >= 0 for n in [*parts, output_tokens]):
                            total = sum(parts) + output_tokens
                        self.report_token_usage(dict(inputTokens=input_tokens, outputTokens=output_tokens, totalTokens=total))
                    if msg.get('is_error') or msg.get('subtype') != 'success':
                        raise RuntimeError(str(msg.get('result') or msg.get('errors') or msg['subtype']))
                    self.text = msg.get('result') or self.text
                    self.save(self.binding)
                    return

    def run(self):
        # A fresh wrapper handles a single turn. The engine's durable native
        # thread belongs to the agent binding and is resumed by the next wrapper.
        threading.Thread(target=pipe_reader, args=(sys.stdin, self.events, 'parent'),
                         daemon=True).start()
        while True:
            _, msg = self.events.get()
            if msg is None:
                return
            kind = msg['type']
            if kind == 'get_state':
                if not shutil.which(self.binary):
                    emit('response', command=kind, id=msg['id'], success=False,
                         error=f'找不到 {self.kernel} 程序 {self.binary}')
                    return
                emit('response', command=kind, id=msg['id'], success=True,
                     data={'model': {'provider': self.kernel, 'id': 'CLI 默认'}})
            elif kind == 'prompt':
                emit('response', command=kind, id=msg['id'], success=True)
                emit('message_start', message={'role':'assistant'})
                error = ''
                try:
                    system = instructions()
                    if self.kernel == 'codex':
                        self.codex(msg['message'], system)
                    elif self.kernel == 'claude':
                        self.claude(msg['message'], system)
                    else:
                        with workspace_bridge() as address:
                            acp.AcpTurn(self).run(msg['message'], system, address)
                except LostConnection as exc:
                    print(str(exc), file=sys.stderr, flush=True)
                    return  # EOF makes the daemon record an unknown execution.
                except Exception as exc:
                    error = str(exc)
                finally:
                    self.close()
                emit('message_end', message={'role':'assistant','content':self.text,'errorMessage':error})
                emit('agent_settled', aborted=self.cancelled)
                return
            elif kind == 'abort':
                emit('response', command=kind, id=msg['id'], success=True)
                emit('agent_settled', aborted=True)
                return


if __name__ == '__main__':
    adapter = Adapter()
    def shutdown(sig, frame):
        raise SystemExit(128 + sig)
    signal.signal(signal.SIGTERM, shutdown)
    adapter.run()
