"""Run the real daemon against a subprocess speaking ACP v1 and Jelli MCP."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import shlex

from agent_workspace import DAEMON, ROOT, connect_assistant, until


CATALOG = ROOT / 'crates/jelli/src/engine/presets.json'
PRESETS = {p['kernel']: p['argv'] for p in json.loads(CATALOG.read_text())
           if p['kernel'] not in ('pi', 'codex', 'claude')}

# The peer's actual wire values differ by CLI. Keep these expectations
# independent from the adapter map so a wrong value fails at session/prompt.
PROFILES = {
    'goose': ('approve', 'smart_approve', 'auto'),
    'kimi': ('default', 'yolo', 'auto'),
    'devin': ('ask', 'smart', 'bypass'),
    'copilot': ('off', 'auto', 'on'),
    'qwen': ('default', 'auto', 'yolo'),
    'antigravity': ('default', 'auto', 'default'),
    'gemini': ('default', 'default', 'yolo'),
    'qoder': ('default', 'auto', 'bypass_permissions'),
    'amp': (None, None, 'bypass'),
    'opencode': ('jelli-supervised', 'jelli-supervised', 'build'),
    'custom': ('ask', 'ask', 'full-access'),
}
CONFIG_IDS = {'copilot': 'allow_all', 'amp': 'permission', 'devin': 'mode', 'goose': 'mode'}


def fixture():
    assert not os.environ.get('JELLI_ENGINE_TOKEN')
    mode = sys.argv[-1]
    kernel = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] not in ('fresh','disconnect') else 'custom'
    targets = PROFILES.get(kernel, (None, None, None))
    choices = sorted({value for value in targets if value})
    config_id = CONFIG_IDS.get(kernel)
    selected = None
    def config(value):
        return {'id':config_id, 'category':'permissions' if kernel == 'copilot' else 'mode',
                'type':'select', 'currentValue':value,
                'options':[{'value':v,'name':v} for v in choices]}

    for line in sys.stdin:
        rpc = json.loads(line)
        method, params = rpc.get('method'), rpc.get('params', {})
        def send(**data):
            print(json.dumps({'jsonrpc': '2.0', **data}), flush=True)
        if method == 'initialize':
            result = {'protocolVersion': 1, 'agentCapabilities': {'loadSession': mode != 'fresh'}, 'authMethods': []}
        elif method in ('session/new', 'session/load'):
            if method == 'session/load':
                assert params['sessionId'] == 'fixture-session'
                send(method='session/update', params={'sessionId': 'fixture-session', 'update': {
                    'sessionUpdate': 'agent_message_chunk', 'content': {'type': 'text', 'text': 'HISTORY_REPLAY'}}})
            if not params['mcpServers']:
                send(id=rpc['id'], result={'sessionId':'probe', 'models':{'availableModels':[{'modelId':'test','name':'Test'}], 'currentModelId':'test'}})
                continue
            bridge, = params['mcpServers']
            req = json.dumps({'jsonrpc':'2.0','id':0,'method':'tools/call','params':{'name':'agent_list','arguments':{}}})
            out = subprocess.check_output([bridge['command'], *bridge['args']], input=req+'\n', text=True)
            assert '小满' in json.loads(out)['result']['content'][0]['text']
            result = {'sessionId':'fixture-session', 'models':{'availableModels':[{'modelId':'test','name':'Test'}], 'currentModelId':'test'}}
            if config_id:
                result['configOptions'] = [config(choices[-1])]
            elif choices:
                result['modes'] = {'availableModes':[{'id':v,'name':v} for v in choices], 'currentModeId':choices[-1]}
            loaded = method == 'session/load'
        elif method == 'session/set_mode':
            selected = params['modeId']
            assert not config_id and selected in choices
            result = {}
        elif method == 'session/set_config_option':
            selected = params['value']
            assert config_id == params['configId'] and selected in choices
            result = {'configOptions':[config(selected)]}
        elif method == 'session/set_model':
            assert params['modelId'] == 'test'
            result = {}
        elif method == 'session/prompt':
            assert params['sessionId'] == 'fixture-session'
            prompt = params['prompt'][-1]['text']
            # A resumed session may receive refreshed context when its
            # fingerprint changes, or after an unconfirmed first turn.
            count = len(params['prompt'])
            assert count in (1, 2)
            if not loaded or prompt == 'after memory change' or (kernel == 'amp' and prompt == 'preset check full'):
                assert count == 2
            if prompt == 'permission check renamed':
                assert loaded and count == 2
                assert 'name: 小满 · 工作中' in params['prompt'][0]['text']
            if count == 2:
                assert '<jelli_instructions>' in params['prompt'][0]['text']
                assert '<agent_profile>' in params['prompt'][0]['text']
                assert '<agent_memory ' in params['prompt'][0]['text']
                assert '# 记忆' in params['prompt'][0]['text']
                assert '# Agent 身份' in params['prompt'][0]['text']
                if prompt == 'after memory change':
                    assert '- first edit' in params['prompt'][0]['text']
            if prompt == 'memory conflict check':
                def memory_tool(name, **arguments):
                    packet = {'jsonrpc':'2.0','id':1,'method':'tools/call',
                              'params':{'name':name,'arguments':arguments}}
                    reply = subprocess.check_output([bridge['command'], *bridge['args']],
                        input=json.dumps(packet)+'\n', text=True)
                    return json.loads(reply)['result']
                read = memory_tool('memory_read')
                assert not read['isError']
                previous = json.loads(read['content'][0]['text'])
                changed = previous['content']+'\n- first edit'
                assert not memory_tool('memory_update',revision=previous['revision'],content=changed)['isError']
                stale = memory_tool('memory_update',revision=previous['revision'],content='overwrite')
                assert stale['isError'] and 'memory_read' in stale['content'][0]['text']
                current = json.loads(memory_tool('memory_read')['content'][0]['text'])
                assert current['content'] == changed and current['revision'] != previous['revision']
                assert not memory_tool('memory_update',revision=current['revision'],content=changed+'\n- merged')['isError']
            prompt_id = rpc['id']
            prompt = params['prompt'][-1]['text']
            if prompt.startswith('【自动化到点事件'):
                send(method='session/update', params={'sessionId':'fixture-session','update':{
                    'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':'执行成功'}}})
                send(id=prompt_id, result={'stopReason':'end_turn'})
                continue
            if kernel != 'custom' and 'preset check ' in prompt:
                wanted = prompt.rsplit('preset check ', 1)[1]
                assert selected == targets[('ask','auto','full').index(wanted)], (kernel, wanted, selected)
                if kernel == 'goose':
                    assert os.environ['GOOSE_MODE'] == selected
                if kernel == 'dsh':
                    assert os.environ['DSH_PERMISSION_MODE'] == ('danger-full-access' if wanted == 'full' else 'read-only')
                if kernel == 'opencode' and wanted != 'full':
                    assert json.loads(os.environ['OPENCODE_CONFIG_CONTENT'])['agent']['jelli-supervised']['permission'] == 'ask'

            if params['prompt'][-1]['text'] == 'history check':
                assert not loaded and 'False:reject_once' in params['prompt'][0]['text']
            if mode == 'disconnect':
                return
            send(id=100, method='session/request_permission', params={
                'sessionId':'fixture-session','toolCall':{'toolCallId':'test','title':'Read fixture'},
                'options':[{'kind':k,'optionId':k,'name':k} for k in ('allow_always','allow_once','reject_once')]})
            continue
        elif method == 'session/cancel':
            send(id=prompt_id,result={'stopReason':'cancelled'})
            continue
        elif method is None and rpc['id'] == 100:
            choice = rpc['result']['outcome']['optionId']
            send(method='session/update', params={'sessionId':'fixture-session','update':{
                'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':f'{loaded}:{choice}'}}})
            result = {'stopReason':'end_turn'}
            if os.environ.get('FIXTURE_USAGE'):
                result['usage'] = {'inputTokens': 15, 'outputTokens': 0, 'totalTokens': 15}
            send(id=prompt_id, result=result)
            continue
        else:
            raise AssertionError(method)
        send(id=rpc['id'], result=result)


def test():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        env = dict(os.environ, JELLI_HOME=tmp)
        def rpc(method, **args):
            return json.loads(subprocess.check_output([DAEMON,'rpc',method,json.dumps(args)],env=env))
        def start():
            proc = subprocess.Popen([DAEMON], env=env)
            until(lambda: (home/'endpoint.json').exists(), 'startup', 10)
            return proc
        presets = PRESETS
        for kernel, (binary, *flags) in presets.items():
            path = home / binary
            path.write_text('#!/bin/sh\nexec ' + shlex.join([sys.executable, str(Path(__file__).resolve()), 'fixture', kernel]) + ' "$@"\n')
            path.chmod(0o700)
        env['PATH'] = tmp + os.pathsep + env['PATH']
        proc = start()
        try:
            settings = {**rpc('snapshot')['settings'], 'name':'小满'}
            cfg = dict(settings, kernel='custom', acp_name='Test', acp_command=sys.executable,
                       acp_args=[str(Path(__file__).resolve()), 'fixture'], acp_model='test')
            connect_assistant(rpc, cfg, '小满')
            if sys.argv[1:2] == ['--retry-ui']:
                command = home / 'missing'
                rpc('settings', **{**cfg, 'acp_command':str(command)})
                rpc('chat', id='missing', text='整理一下这份笔记')
                until(lambda: any(m['id'] == 'missing' and m['status'] == 'not_sent'
                                  for m in rpc('snapshot')['messages']), 'confirmed unsent', 10)
                command.symlink_to(sys.executable)
                cli = os.environ.get('NSH_BIN', str(ROOT / 'toolchain/nsh/target/debug/nsh'))
                subprocess.run([ROOT / "scripts/nsh-isolated", cli, 'test', 'app/MessageRetry.test.tsx', *sys.argv[2:]], cwd=ROOT, env=env, check=True)
                pending = until(lambda: next((a for a in rpc('snapshot')['approvals']
                                              if a['status'] == 'pending'), None), 'retried prompt', 10)
                rpc('approval', id=pending['id'], decision='decline')
                until(lambda: rpc('snapshot')['main_status'] == 'idle', 'retry settled', 10)
                users = [m for m in rpc('snapshot')['messages'] if m['role'] == 'user']
                assert [(m['id'], m['status']) for m in users] == [('missing', 'sent')], users
                return
            if sys.argv[1:2] == ['--ui']:
                rpc('settings', **{**cfg, 'kernel':'codex', 'acp_name':''})
                rpc('save_local_engine', id='', name='协议测试', command=cfg['acp_command'], args=cfg['acp_args'], model='test')
                cli = os.environ.get('NSH_BIN', str(ROOT / 'toolchain/nsh/target/debug/nsh'))
                subprocess.run([ROOT / "scripts/nsh-isolated", cli, 'test', 'app/Acp.test.tsx', *sys.argv[2:]], cwd=ROOT, env=env, check=True)
                saved = rpc('snapshot')['settings']
                assert (saved['kernel'], saved['acp_name']) == ('custom', '协议测试')
                return
            for index, decision in enumerate(['decline','accept']):
                rpc('chat', id=str(index), text='permission check' if index == 0 else 'memory conflict check')
                def permission():
                    snap = rpc('snapshot')
                    if snap['error']:
                        raise RuntimeError(snap['error'])
                    return next((a for a in snap['approvals'] if a['status']=='pending'), None)
                if index == 1:
                    for _ in range(3):
                        write = until(permission, 'memory write approval', 12)
                        assert write['method'] == 'workspace/memory_update'
                        rpc('approval', id=write['id'], decision='accept')
                        until(lambda: all(a['id'] != write['id'] or a['status'] != 'pending'
                                          for a in rpc('snapshot')['approvals']), 'write decision', 5)
                approval = until(permission, 'permission request', 12)
                rpc('approval', id=approval['id'], decision=decision)
                expected = ['False:reject_once','True:allow_once'][index]
                until(lambda: any(m['text']==expected for m in rpc('snapshot')['messages']), expected, 12)
                until(lambda: rpc('snapshot')['main_status']=='idle','idle',10)
                if index == 0:
                    rpc('daemon_exit')
                    proc.wait(timeout=10)
                    (home/'endpoint.json').unlink(missing_ok=True)
                    proc = start()
            assert rpc('memory_read')['content'].endswith('- first edit\n- merged')
            rpc('chat', id='after-memory', text='after memory change')
            approval = until(permission, 'after memory change permission', 12)
            rpc('approval', id=approval['id'], decision='accept')
            until(lambda: rpc('snapshot')['messages'][-1]['text'] == 'True:allow_once', 'after memory change result', 12)
            until(lambda: rpc('snapshot')['main_status'] == 'idle', 'after memory change settled', 10)
            for kernel in presets:
                rpc('settings', **{**settings, 'kernel':kernel})
                for mode in ('ask', 'auto', 'full'):
                    rpc('set_permission', mode=mode)
                    rpc('chat', id=kernel+'-'+mode, text='preset check '+mode)
                    if kernel == 'amp' and mode != 'full':
                        until(lambda: any(m['id'] == kernel+'-'+mode and m['status'] == 'not_sent'
                                          for m in rpc('snapshot')['messages']), 'Amp restricted mode blocked', 12)
                        assert '受限权限' in rpc('snapshot')['error']
                        continue
                    if mode != 'full':
                        approval = until(permission, kernel + ' permission', 12)
                        rpc('approval', id=approval['id'], decision='decline')
                    restored = mode != 'ask' and kernel not in ('dsh','goose') and (kernel, mode) != ('opencode', 'full')
                    expected = f'{restored}:' + (
                        'allow_once' if mode == 'full' else 'reject_once')
                    until(lambda: rpc('snapshot')['messages'][-1]['text'] == expected,
                          kernel + ' ' + mode + ' result', 12)
                    until(lambda: rpc('snapshot')['main_status']=='idle', kernel + ' settled', 10)
            rpc('set_permission', mode='ask')
            fresh = {**cfg, 'acp_args':[*cfg['acp_args'],'fresh']}
            rpc('settings', **fresh)
            for index, prompt in enumerate(('initial', 'history check', 'please cancel')):
                rpc('chat', id='fresh-'+str(index), text=prompt)
                approval = until(permission, 'fresh session permission', 10)
                if index == 2:
                    rpc('main_stop')
                else:
                    rpc('approval', id=approval['id'], decision='decline')
                until(lambda: rpc('snapshot')['main_status']=='idle', 'fresh session settled', 10)
            rpc('settings', **{**cfg,'acp_command':str(home/'missing')})
            rpc('chat', id='missing', text='check missing command')
            until(lambda: '找不到' in rpc('snapshot')['error'], 'missing executable', 10)
            rpc('settings', **{**cfg,'acp_args':[*cfg['acp_args'],'disconnect']})
            rpc('chat', id='lost', text='unknown outcome')
            until(lambda: '中断' in rpc('snapshot')['error'], 'lost connection', 10)
        finally:
            proc.terminate()
            proc.wait(timeout=10)
    print(f'PASS {len(presets)} builtin launches and custom ACP; MCP, model, permissions, cancellation, load, history fallback, missing executable and lost connection')


if __name__ == '__main__':
    if sys.argv[1:2] == ['fixture']:
        if len(sys.argv) > 2 and sys.argv[2] not in ('fresh', 'disconnect'):
            presets = PRESETS
            flags = sys.argv[3:]
            if sys.argv[2] == 'grok' and flags[:1] == ['--permission-mode']:
                assert flags[1] in ('default', 'auto', 'bypassPermissions')
                flags = flags[2:]
            if sys.argv[2] == 'antigravity' and flags[-1:] == ['--dangerously-skip-permissions']:
                flags = flags[:-1]
            assert flags == presets[sys.argv[2]][1:]
        fixture()
    else:
        test()
