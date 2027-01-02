"""Exercise Jelli's workspace tools using the actual turn token and HTTP server."""
import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import urllib.request
import uuid

from agent_workspace import ROOT, until
from local_setup import LOCAL_RPC, custom, running

PI = """#!/usr/bin/env python3
import json, os, pathlib, sys
for line in sys.stdin:
    msg = json.loads(line)
    if msg["type"] == "get_state":
        print(json.dumps({"type":"response","id":"state","success":True}), flush=True)
    if msg["type"] == "prompt":
        pathlib.Path("token").write_text(os.environ["JELLI_ENGINE_TOKEN"])
    if msg["type"] == "abort":
        print(json.dumps({"type":"agent_settled","aborted":True}), flush=True)
"""


def run():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        pi = home / 'pi'
        pi.write_text(PI)
        pi.chmod(0o700)
        with running(home) as rpc, ThreadPoolExecutor() as pool:
            settings = custom(rpc('snapshot')['settings'])
            proof = rpc('connect_agent', **settings)
            rpc('complete_setup', **{**settings, 'name': '测试', 'connection': proof})
            rpc('settings', **{**settings, 'name': '测试', 'kernel': 'pi',
                               'workspace': tmp, 'pi_path': str(pi)})
            endpoint = json.loads((home / 'endpoint.json').read_text())

            def engine(method, **args):
                request = urllib.request.Request('http://' + endpoint['address'] + '/rpc',
                    data=json.dumps(dict(method=method, args=args)).encode(),
                    headers={'Authorization': 'Bearer ' + (home / 'token').read_text()})
                with LOCAL_RPC.open(request, timeout=10) as response:
                    return json.load(response)

            def begin(mode):
                (home / 'token').unlink(missing_ok=True)
                rpc('set_permission', mode=mode)
                rpc('chat', id=str(uuid.uuid4()), text='test')
                until((home / 'token').exists, mode, 8)

            def pending():
                return next((item for item in rpc('snapshot')['approvals']
                             if item['status'] == 'pending'), None)

            begin('ask')
            assert 'error' in engine('set_permission', mode='full')
            assert 'error' in engine('set_default_agent_permission', mode='full')
            assert rpc('snapshot')['default_agent_permission'] == 'ask'
            for invalid in ('unknown', '', None, 1):
                assert 'error' in engine('agent_create', name='Invalid', permission=invalid)
                assert pending() is None
            assert all(a['name'] != 'Invalid' for a in rpc('snapshot')['agents'])
            call = pool.submit(engine, 'agent_create', name='Changed')
            approval = until(pending, 'creation approval', 4)
            assert '需要确认' in approval['detail']
            rpc('set_default_agent_permission', mode='full')
            rpc('approval', id=approval['id'], decision='accept')
            assert '默认权限已更改' in call.result()['error']
            assert all(a['name'] != 'Changed' for a in rpc('snapshot')['agents'])
            manual = rpc('create_assistant', name='Manual', mascot='star', tint='#20d6a5ff')
            rpc('set_default_agent_permission', mode='auto')
            assert rpc('snapshot', agentId=manual)['permission_mode'] == 'full'
            assert rpc('snapshot')['permission_mode'] == 'ask'
            image = home / 'portrait.png'
            image.write_bytes((ROOT / 'app/gallery-fixtures/portrait.png').read_bytes())
            call = pool.submit(engine, 'agent_update_profile', agent_id=manual, avatar_path=image.name)
            approval = until(pending, 'avatar approval', 4)
            assert approval['method'] == 'workspace/agent_update_profile'
            rpc('approval', id=approval['id'], decision='accept')
            avatar = call.result()['result']['avatar_id']
            assert avatar
            call = pool.submit(engine, 'agent_update_profile', agent_id=manual, avatar_reset=True)
            approval = until(pending, 'avatar reset approval', 4)
            rpc('approval', id=approval['id'], decision='decline')
            assert '未授权' in call.result()['error']
            assert next(a['avatar_id'] for a in rpc('snapshot')['agents'] if a['id'] == manual) == avatar
            document = engine('memory_read')['result']
            memory_file = home / 'agents' / rpc('snapshot')['main_agent_id'] / 'MEMORY.md'
            original = memory_file.read_bytes()
            proposed = document['content'] + '\n- approved fact'
            def request_write():
                return pool.submit(engine, 'memory_update', revision=document['revision'], content=proposed)
            for decision in ('decline', 'accept'):
                write = request_write()
                approval = until(pending, 'memory approval', 4)
                assert approval['method'] == 'workspace/memory_update'
                assert memory_file.read_bytes() == original
                rpc('approval', id=approval['id'], decision=decision)
                reply = write.result()
                if decision == 'decline':
                    assert 'error' in reply
                    assert memory_file.read_bytes() == original
                    assert engine('memory_read')['result'] == document
                else:
                    assert 'result' in reply
                    assert memory_file.read_text() == proposed
                    assert engine('memory_read')['result']['revision'] != document['revision']
            routine = dict(title='每周核对', prompt='列出待核对的事项', time='09:30',
                           frequency='weekly', weekdays=[1, 4], timezone='Asia/Shanghai')
            for decision in ('decline', 'accept'):
                call = pool.submit(engine, 'routine_create', **routine)
                approval = until(pending, 'routine approval', 4)
                assert approval['method'] == 'workspace/routine_create'
                assert engine('routine_list')['result'] == []
                rpc('approval', id=approval['id'], decision=decision)
                result = call.result()
                if decision == 'decline':
                    assert 'error' in result and engine('routine_list')['result'] == []
                else:
                    routine_id = result['result']['id']
                    assert [r['id'] for r in engine('routine_list')['result']] == [routine_id]
            pause = pool.submit(engine, 'routine_set_enabled', id=routine_id, enabled=False)
            approval = until(pending, 'routine pause approval', 4)
            assert approval['method'] == 'workspace/routine_set_enabled'
            rpc('approval', id=approval['id'], decision='decline')
            assert 'error' in pause.result()
            assert engine('routine_list')['result'][0]['enabled'] is True

            def created_links():
                return [m['related_agent_id'] for m in rpc('snapshot')['messages']
                        if m.get('agent_created')]

            for decision, name in [('decline', 'Denied'), ('accept', 'Approved')]:
                before_links = created_links()
                call = pool.submit(engine, 'agent_create', name=name, permission='full')
                approval = until(pending, 'workspace approval', 4)
                assert approval['method'] == 'workspace/agent_create'
                assert '完全访问' in approval['detail']
                assert 'error' in engine('approval_answer', id=approval['id'], decision='accept')
                assert all(a['name'] != name for a in rpc('snapshot')['agents'])
                assert created_links() == before_links
                if decision == 'accept':
                    # A change to the fallback does not change an explicit request.
                    rpc('set_default_agent_permission', mode='ask')
                rpc('approval', id=approval['id'], decision=decision)
                result = call.result()
                assert ('result' in result) == (decision == 'accept')
                if decision == 'accept':
                    approved = result['result']['id']
                    assert created_links() == [*before_links, approved]
                    assert rpc('snapshot', agentId=approved)['permission_mode'] == 'full'
                else:
                    assert created_links() == before_links
            assert rpc('snapshot')['default_agent_permission'] == 'ask'
            main = rpc('snapshot')['main_agent_id']
            successor = rpc('agent_create', name='Successor')['id']
            # Keep the explicitly approved Agent for the persistence check after restart.
            target = rpc('agent_create', name='Accepted')['id']

            avatars = home / 'avatars'
            avatars.mkdir(exist_ok=True)
            private = avatars / f'{uuid.uuid4()}.png'
            shared = avatars / f'{uuid.uuid4()}.png'
            private.write_bytes(b'private')
            shared.write_bytes(b'shared')
            rpc('rename_agent', agentId=target, name='Accepted', avatarId=private.stem)
            rpc('rename_agent', agentId=main, name='测试', avatarId=shared.stem)
            rpc('rename_agent', agentId=successor, name='Successor', avatarId=shared.stem)

            def avatar_ids():
                return {a['id']: a['avatar_id'] for a in rpc('snapshot')['agents']}

            assert avatar_ids()[target] == private.stem
            assert avatar_ids()[main] == avatar_ids()[successor] == shared.stem

            def roster():
                return {a['id'] for a in rpc('agent_list')}

            # Switching the main Agent while approval is pending revokes the caller's authority.
            call = pool.submit(engine, 'agent_delete', agent_id=target)
            approval = until(pending, 'delete before main switch', 4)
            rpc('set_main_agent', agent_id=successor, request_id=str(uuid.uuid4()))
            rpc('approval', agentId=main, id=approval['id'], decision='accept')
            assert 'error' in call.result() and target in roster()
            assert private.read_bytes() == b'private'
            assert 'error' in engine('agent_delete', agentId=successor, agent_id=target)
            assert pending() is None
            rpc('set_main_agent', agent_id=main, request_id=str(uuid.uuid4()))
            for decision in ('decline', 'accept'):
                call = pool.submit(engine, 'agent_delete', agent_id=target)
                approval = until(pending, 'delete approval', 4)
                assert approval['method'] == 'workspace/agent_delete'
                assert 'Accepted' in approval['detail'] and target in approval['detail']
                assert target in roster()
                rpc('approval', id=approval['id'], decision=decision)
                reply = call.result()
                if decision == 'decline':
                    assert 'error' in reply and target in roster()
                    assert avatar_ids()[target] == private.stem
                    assert private.read_bytes() == b'private'
                else:
                    assert reply['result'] == {'id': target, 'name': 'Accepted'}
                    assert target not in roster()
                    assert not private.exists()
                    assert shared.read_bytes() == b'shared'
            call = pool.submit(engine, 'agent_create', name='Cancelled', duty='fixture')
            approval = until(pending, 'stop pending approval', 4)
            rpc('main_stop')
            assert 'error' in call.result()
            assert all(a['name'] not in ('Denied', 'Cancelled') for a in rpc('snapshot')['agents'])
            # Cancelling an approval can return before the engine settles. An input
            # sent while stopping belongs to that turn, not a fresh permission test.
            until(lambda: rpc('snapshot')['main_status'] == 'idle', 'stopped', 5)
            begin('auto')
            assert rpc('snapshot')['effective_permission_mode'] == 'ask'
            rpc('main_stop')
            until(lambda: rpc('snapshot')['main_status'] == 'idle', 'stopped', 5)
            begin('full')
            assert 'error' in engine('set_default_agent_permission', mode='full')
            for mode in ('ask', 'auto', 'full'):
                child = engine('agent_create', name='Explicit-' + mode, permission=mode)['result']
                assert rpc('snapshot', agentId=child['id'])['permission_mode'] == mode
                assert pending() is None
            assert [a['id'] for a in engine('agent_list')['result'] if a['is_main']] == [main]
            assert 'error' in engine('agent_delete', agent_id=main)
            assert 'error' in engine('delete_agent', agent_id=successor, request_id=str(uuid.uuid4()))
            assert engine('agent_delete', agent_id=successor)['result'] == {'id': successor, 'name': 'Successor'}
            assert successor not in roster() and main in roster()
            assert avatar_ids()[main] == shared.stem
            assert shared.read_bytes() == b'shared'
            assert 'result' in engine('agent_create', name='Full', duty='fixture')
            worker = next(a['id'] for a in rpc('snapshot')['agents'] if a['name'] == 'Full')
            assert rpc('snapshot', agentId=worker)['permission_mode'] == 'ask'
            # Agent IDs supplied by a tool caller cannot switch the authenticated identity.
            assert rpc('routine_list', agentId=worker) == []
            assert engine('routine_list', agentId=worker)['result'][0]['id'] == routine_id
            assert 'result' in engine('routine_set_enabled', id=routine_id, enabled=False)
            assert rpc('routine_list')[0]['enabled'] is False
            cli = ROOT / 'scripts' / 'jelli'
            env = {**os.environ, 'JELLI_HOME': tmp}
            created = json.loads(subprocess.check_output([
                cli, 'schedules', 'create', '--daily', '07:00', '--prompt', 'CLI reminder'
            ], env=env))
            scoped = {**env, 'JELLI_ENDPOINT': 'http://' + endpoint['address'] + '/rpc',
                      'JELLI_ENGINE_TOKEN': (home / 'token').read_text()}
            config = json.loads(subprocess.check_output([cli, 'mcp-config'], env=scoped))
            assert scoped['JELLI_ENGINE_TOKEN'] not in json.dumps(config)
            mcp = config['mcpServers']['jelli']
            request = {'jsonrpc':'2.0','id':1,'method':'tools/call',
                       'params':{'name':'routine_list','arguments':{'agentId':worker,'all':True}}}
            packet = subprocess.check_output([mcp['command'], *mcp['args']], env=scoped,
                input=json.dumps(request)+'\n', text=True)
            rows = json.loads(json.loads(packet)['result']['content'][0]['text'])
            assert [r['id'] for r in rows] == [routine_id,created['id']]
            assert subprocess.run([cli,'sessions','list'],env=scoped,capture_output=True).returncode == 1
            other = rpc('routine_create',agentId=worker,**routine)
            assert 'error' in engine('routine_cancel',id=other['id'],version=1,agentId=worker)
            assert 'error' in engine('routine_edit',id=other['id'],version=1,time='10:00')
            assert rpc('routine_list',agentId=worker)[0]['enabled']
            assert 'result' in engine('routine_cancel',id=created['id'],version=1)
            rpc('set_permission', agentId=worker, mode='full')
            rpc('main_stop')
            until(lambda: rpc('snapshot')['main_status'] == 'idle', 'stopped', 5)
            # Dispatch from a supervised conversation to a fully authorized worker.
            # Admission must take the less permissive mode, even after a settings change.
            begin('ask')
            dispatched = pool.submit(engine, 'task_start', title='fixture', goal='fixture', target_id=worker)
            approval = until(pending, 'delegate approval', 4)
            rpc('approval', id=approval['id'], decision='accept')
            worker_task = dispatched.result()['result']['id']
            rpc('main_stop')
            until(lambda: rpc('snapshot', agentId=worker_task)['effective_permission_mode'] == 'ask',
                  'delegated permission ceiling', 8)
            rpc('main_stop', agentId=worker_task)
            rpc('set_permission', mode='full')
            rpc('set_default_agent_permission', mode='auto')
        with running(home) as rpc:
            assert rpc('snapshot')['default_agent_permission'] == 'auto'
            assert rpc('snapshot', agentId=manual)['permission_mode'] == 'full'
            assert rpc('snapshot', agentId=approved)['permission_mode'] == 'full'
            assert roster().isdisjoint({successor, target})
            assert not private.exists()
            assert avatar_ids()[main] == shared.stem
            assert shared.read_bytes() == b'shared'
            restored, cancelled = rpc('routine_list')
            assert cancelled['state'] == 'cancelled'
            assert restored['id'] == routine_id and restored['enabled'] is False
            assert restored['timezone'] == 'Asia/Shanghai' and restored['weekdays'] == [1, 4]
            assert rpc('memory_read')['content'] == proposed
            assert rpc('snapshot')['permission_mode'] == 'full'
            assert rpc('snapshot', agentId=worker)['permission_mode'] == 'full'
    print('PASS memory and routine approval, denial, agent scope, cancellation, Pi fallback, delegated ceiling and restart')


if __name__ == '__main__':
    run()
