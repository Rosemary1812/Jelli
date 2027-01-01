"""Exercise first-run setup and a persisted Wuu workspace through the real daemon."""
from legacy_workspace import write_legacy_workspace
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
import json
import os
from pathlib import Path
import shlex
import sqlite3
import subprocess
import sys
import tempfile
import threading
import urllib.request

from agent_workspace import DAEMON, ROOT, until

# These tests connect only to their temporary daemon, even on a proxied desktop.
LOCAL_RPC = urllib.request.build_opener(urllib.request.ProxyHandler({}))


@contextmanager
def running(home, binary=DAEMON, extra_path=None):
    env = {**os.environ, 'JELLI_HOME': str(home)}
    if binary != DAEMON:
        env['PERSONAL_HOME'] = str(home)  # Older release under test.
    if extra_path:
        env['PATH'] = extra_path + os.pathsep + env['PATH']
    endpoint = home / 'endpoint.json'
    endpoint.unlink(missing_ok=True)
    proc = subprocess.Popen([binary], env=env)
    try:
        until(endpoint.exists, 'daemon endpoint', 5)

        def rpc(method, **args):
            result = subprocess.run([DAEMON, 'rpc', method, json.dumps(args)],
                                    env=env, capture_output=True, text=True, timeout=35 if method == 'create_assistant' else 12)
            if result.returncode:
                raise ValueError(result.stderr)
            return json.loads(result.stdout)

        yield rpc
    finally:
        proc.terminate()
        proc.wait(5)


def rejected(rpc, method, **args):
    try:
        rpc(method, **args)
    except ValueError:
        return
    raise AssertionError(f'{method} unexpectedly succeeded')


def custom(settings):
    return {**settings, 'kernel': 'custom', 'acp_name': 'Local fixture',
            'acp_command': sys.executable, 'acp_args': [str(ROOT / 'tests/acp.py'), 'fixture']}


def test_profile_avatars():
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder) / 'data'
        workspace = Path(folder) / 'project'
        workspace.mkdir()
        sources = [ROOT / 'app/gallery-fixtures' / name for name in ('portrait.png', 'wide.png')]
        sources.append(ROOT / 'app/assets/icon.png')
        method = 'agent_update_profile'

        def avatars():
            return {a['id']: a['avatar_id'] for a in rpc('snapshot')['agents']}

        with running(home) as rpc:
            cfg = dict(custom(rpc('snapshot')['settings']), workspace=str(workspace))
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='Main', connection=proof))
            agents = [rpc('agent_create', name=name)['id'] for name in ('Owl', 'Butterfly', 'Rocket')]
            saved = {}
            for aid, source in zip(agents, sources):
                file = workspace / source.name
                file.write_bytes(source.read_bytes())
                result = rpc(method, agent_id=aid, avatar_path=file.name)
                file.unlink()
                saved[aid] = result['avatar_id']
            assert len(set(saved.values())) == 3
            expected = avatars()
            assert all(expected[aid] == avatar for aid, avatar in saved.items())

        with running(home) as rpc:
            assert avatars() == expected
            images = home / 'avatars'
            assert len({p.read_bytes() for p in images.glob('*.png')}) == 3
            aid = agents[0]
            rpc(method, agent_id=aid, name='Night owl', duty='Watch')
            file.write_bytes(b'not a png')
            for args in (dict(avatar_path=file.name), dict(avatar_attachment_id='missing'),
                         dict(avatar_reset=True, avatar_path=file.name)):
                rejected(rpc, method, agent_id=aid, **args)
            file.write_bytes(sources[-1].read_bytes())
            outside = Path(folder) / 'outside.png'
            outside.write_bytes(file.read_bytes())
            rejected(rpc, method, agent_id=aid, avatar_path='../outside.png')
            if os.name != 'nt':
                (workspace / 'link').symlink_to(outside)
                rejected(rpc, method, agent_id=aid, avatar_path='link')
            rejected(rpc, method, agent_id=aid, avatar_path=str(file), name='Rocket')
            assert avatars() == expected and len(list(images.glob('*.png'))) == 3
            new = rpc(method, agent_id=aid, avatar_path=str(file))['avatar_id']
            assert new and new != saved[aid] and not (images / (saved[aid] + '.png')).exists()
            assert rpc(method, agent_id=aid, avatar_reset=True, avatar='star')['mascot'] == 'star'
            expected[aid] = ''
            assert avatars() == expected and not (images / (new + '.png')).exists()


def test_setup():
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        with running(home) as rpc:
            fresh = rpc('snapshot')
            aid = fresh['main_agent_id']
            assert fresh['setup'] == 'new'
            assert not rpc('agent_skills', agentId=aid)
            rejected(rpc, 'agent_skills', agentId='missing')
            assert not fresh['settings']['kernel'] and not fresh['settings']['name']
            rejected(rpc, 'chat', id='too-soon', text='hello')
            cfg = custom(fresh['settings'])
            rejected(rpc, 'settings', **{**cfg, 'name': '提前命名'})
            rejected(rpc, 'connect_agent', **{**cfg, 'acp_command': str(home / 'missing')})
            marker = home / 'slow-probe-started'
            script = (f'import time, os, sys; from pathlib import Path; Path({str(marker)!r}).touch(); '
                      'time.sleep(2); os.execv(sys.executable, [sys.executable, *sys.argv[1:]])')
            slow = {**cfg, 'acp_args': ['-c', script, *cfg['acp_args']]}
            with ThreadPoolExecutor(max_workers=1) as pool:
                stalled = pool.submit(rejected, rpc, 'connect_agent', **slow)
                until(marker.exists, 'probe started', 5)
                assert rpc('snapshot')['setup'] == 'new'
                proof = rpc('connect_agent', **cfg)
                assert not stalled.done(), 'the probe blocked other RPCs'
                stalled.result(timeout=6)
            rejected(rpc, 'connect_agent', **{**cfg, 'acp_command': str(home / 'missing')})
            assert rpc('snapshot')['setup'] == 'new'
            complete = {**cfg, 'name': '小满', 'connection': proof}
            rejected(rpc, 'complete_setup', **{**complete, 'acp_args': []})
            rejected(rpc, 'complete_setup', **{**complete, 'name': '   '})
            rpc('complete_setup', **complete)
            rejected(rpc, 'complete_setup', **complete)
            assert rpc('snapshot')['setup'] == 'ready'
            second = rpc('agent_create', name='阿青', duty='帮忙核查', kernel='pi')['id']

        database = home / 'jelli.sqlite'
        with sqlite3.connect(database) as db:
            state = json.loads(db.execute('SELECT body FROM agents_workspace').fetchone()[0])
            old = state['members'][aid]
            old['settings']['kernel'] = 'wuu'
            # A previous release left one message queued when it exited.
            message = {'id': 'queued-old', 'role': 'user', 'text': '核对旧事项',
                       'status': 'queued', 'at': '1780000000', 'reply_to': ''}
            old['messages'].append(dict(message, id='prior', text='旧对话内容', status='sent'))
            old['messages'].append(message)
            old['queue'].append({'id': 'queued-old', 'assignment': None, 'status': 'queued',
                                 'text': message['text'], 'revision': 0})
            old['memories'].append({'id': 'memory-old', 'text': '蓝色', 'source': '蓝色'})
            old_session = old['session']
            write_legacy_workspace(db, state)

        # Closing and reopening the app without choosing an engine must remain safe.
        for _ in range(2):
            with running(home) as rpc:
                old = rpc('snapshot')
                assert old['setup'] == 'migration' and old['settings']['name'] == '小满'
                assert old['pi_session'] == old_session
                assert old['messages'][-1]['status'] == 'queued'
                assert old['memories'][0]['id'] == 'memory-old'
                assert rpc('snapshot', agentId=second)['setup'] == 'ready'
                assert not rpc('snapshot')['error']
                rejected(rpc, 'settings', **complete)

        with running(home) as rpc:
            cfg = custom(rpc('snapshot')['settings'])
            proof = rpc('connect_agent', **cfg)
            complete = {**cfg, 'connection': proof}
            rejected(rpc, 'complete_setup', **{**complete, 'name': '错误地改名'})
            rejected(rpc, 'complete_setup', **{**complete, 'agentId': second})
            rpc('complete_setup', **complete)

            def pending():
                state = rpc('snapshot')
                assert not state['error'], state['error']
                return next((a for a in state['approvals'] if a['status'] == 'pending'), None)

            approval = until(pending, 'resumed queued turn', 10)
            with sqlite3.connect(database) as db:
                member = json.loads(db.execute('SELECT body FROM agents_workspace').fetchone()[0])['members'][aid]
                turn, = member['queue']
                assert turn['id'] == 'queued-old' and turn['status'] == 'sending'
                assert turn['text'] == '核对旧事项'
                assert '旧对话内容' in turn['handoff'] and '核对旧事项' not in turn['handoff']
                assert '已创建 阿青' not in turn['handoff']
            rpc('approval', id=approval['id'], decision='decline')
            until(lambda: rpc('snapshot')['main_status'] == 'idle', 'queued turn completed', 10)

        with running(home) as rpc:
            view = rpc('snapshot')
            assert view['setup'] == 'ready' and view['selected_agent_id'] == aid
            assert view['settings']['name'] == '小满' and view['pi_session'] != old_session
            assert view['memories'][0]['id'] == 'memory-old'
            assert [m['id'] for m in view['messages']].count('reply:queued-old') == 1
            assert view['messages'][-1]['text'] == 'False:reject_once'


def test_multiple_connections():
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        fixture = home / 'devin'
        fixture.write_text('#!/bin/sh\nexec ' + shlex.join([
            sys.executable, str(ROOT / 'tests/acp.py'), 'fixture', 'devin',
        ]) + ' "$@"\n')
        fixture.chmod(0o700)
        with running(home, extra_path=folder) as rpc:
            settings = rpc('snapshot')['settings']
            first = dict(settings, kernel='devin')
            proof = rpc('connect_agent', **first)
            second = custom(settings)
            other = rpc('connect_agent', **second)
            rejected(rpc, 'complete_setup', **dict(first, name='小满', connection=other))
            rpc('complete_setup', **dict(first, name='小满', connection=proof))
            assert rpc('snapshot')['settings']['kernel'] == 'devin'


def test_manual_creation():
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory)
        look = dict(mascot='star', tint='#20d6a5ff')
        avatar = '6dcf72cc-bdf6-4e00-933d-fd7ee0c32930'
        main_avatar = '87ad5024-5efa-498d-a124-59d7e5b4caa8'
        avatar_file = home / 'avatars' / (avatar + '.png')
        main_file = home / 'avatars' / (main_avatar + '.png')
        avatar_file.parent.mkdir()
        pending = avatar_file.parent / 'pending'
        pending.mkdir()
        crop = pending / avatar_file.name
        crop.touch()
        main_file.touch()
        with running(home) as rpc:
            cfg = custom(rpc('snapshot')['settings'])
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='小满', connection=proof))
            before = rpc('snapshot')
            for name in ['   ', ' 小满 ']:
                rejected(rpc, 'create_assistant', name=name, **look)
            rejected(rpc, 'create_assistant', name='小星', mascot='star', tint='bad')
            rejected(rpc, 'create_assistant', name='小星', engine='missing', **look)
            assert len(rpc('snapshot')['agents']) == 1
            rejected(rpc, 'create_assistant', name='小星', avatarId='../file', **look)
            rejected(rpc, 'create_assistant', name='小满', avatarId=avatar, **look)
            assert crop.exists() and not avatar_file.exists()
            aid = rpc('create_assistant', name=' 小星 ', avatarId=avatar, **look)
            crop.unlink()
            assert avatar_file.exists()
            rpc('rename_agent', name='小满', avatarId=main_avatar)
            rpc('rename_agent', name='小星', agentId=aid, **look)
            for invalid in (avatar.upper(), avatar.replace('-', ''), None, 1):
                rejected(rpc, 'rename_agent', name='错误', agentId=aid, avatarId=invalid)
            key = rpc('save_local_engine', id='', name='第二内核', command=cfg['acp_command'],
                      args=cfg['acp_args'], model='')
            rejected(rpc, 'create_assistant', name='不可用', model='missing', **look)
            rejected(rpc, 'create_assistant', name='内核变化', kernel='pi', **look)
            other = rpc('create_assistant', name='阿青', engine=key, model='test', **look)
            assert rpc('snapshot')['settings'] == before['settings']
            assert rpc('snapshot', agentId=other)['settings']['acp_name'] == '第二内核'
            assert rpc('snapshot')['messages'] == before['messages']
        with running(home) as rpc:
            assert rpc('snapshot', agentId=other)['settings']['acp_model'] == 'test'
            view = rpc('snapshot', agentId=aid)
            assert view['settings'] == dict(before['settings'], name='小星', duty='')
            assert not view['messages'] and view['pi_session'] != before['pi_session']
            agent = next(a for a in view['agents'] if a['id'] == aid)
            assert all(agent[k] == v for k, v in look.items())
            avatars = {a['id']: a['avatar_id'] for a in view['agents']}
            assert avatars == {aid: avatar, other: '', view['main_agent_id']: main_avatar}
            rpc('rename_agent', name='阿青', agentId=other, avatarId=avatar)
            rpc('rename_agent', name='小星', agentId=aid, avatarId='')
            assert avatar_file.exists() and main_file.exists()
            rpc('delete_agent', agent_id=other, request_id='delete-with-avatar')
            assert not avatar_file.exists() and main_file.exists()
            rejected(rpc, 'rename_agent', name='小星', agentId=aid, avatarId=avatar)
            cleared = next(a for a in rpc('snapshot')['agents'] if a['id'] == aid)
            assert not cleared['avatar_id'] and all(cleared[k] == v for k, v in look.items())
            created = rpc('agent_create', name='聊天创建')
            another = rpc('agent_create', name='另一位聊天创建')
            rejected(rpc, 'agent_create', name='聊天创建')
            rejected(rpc, 'agent_create', name='')
            links = rpc('snapshot')['messages'][-2:]
            assert [link['related_agent_id'] for link in links] == [created['id'], another['id']]
            assert all(link['agent_created'] and link['role'] == 'agent' and link['status'] == 'sent'
                       and not link['text'] and not link['related_task_id'] for link in links)
        with running(home) as rpc:
            reopened = rpc('snapshot')
            assert reopened['messages'][-2:] == links
            assert {a['id']: a['name'] for a in reopened['agents']}[created['id']] == '聊天创建'
            assert not rpc('snapshot', agentId=created['id'])['messages']
            assert not rpc('snapshot', agentId=another['id'])['messages']


def install_model_fixtures(home):
    for kernel in ('codex', 'pi'):
        cli = home / kernel
        cli.write_text('#!/bin/sh\nFIXTURE_MODE=' + kernel + ' FIXTURE_PID=' + shlex.quote(str(home / 'pid'))
                       + ' exec ' + shlex.join([sys.executable, str(ROOT / 'tests/connection.py')]) + ' "$@"\n')
        cli.chmod(0o700)


def test_creation_models():
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory)
        install_model_fixtures(home)
        look = dict(mascot='star', tint='#20d6a5ff')
        with running(home, extra_path=directory) as rpc:
            cfg = dict(rpc('snapshot')['settings'], kernel='codex', codex_path=str(home / 'codex'),
                       pi_path=str(home / 'pi'), codex_model='fixture-reasoner', thinking_effort='high')
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **dict(cfg, name='小满', connection=proof))
            rejected(rpc, 'create_assistant', name='无效', model='missing', **look)
            default = rpc('create_assistant', name='默认', model='', **look)
            # A valid Codex handshake can outlast the ordinary ten-second RPC deadline.
            codex = home / 'codex'
            codex.write_text(codex.read_text().replace('#!/bin/sh\n', '#!/bin/sh\nsleep 11\n'))
            explicit = rpc('create_assistant', name='指定', model='fixture-reasoner', **look)
            pi = rpc('create_assistant', name='多厂商', engine='pi', model='local', provider='fixture', **look)
        with running(home) as rpc:
            assert rpc('snapshot')['settings']['thinking_effort'] == 'high'
            settings = rpc('snapshot', agentId=default)['settings']
            assert not settings['codex_model'] and not settings['thinking_effort']
            assert rpc('snapshot', agentId=explicit)['settings']['codex_model'] == 'fixture-reasoner'
            settings = rpc('snapshot', agentId=pi)['settings']
            assert (settings['kernel'], settings['provider'], settings['model']) == ('pi', 'fixture', 'local')
            assert rpc('agent_skills', agentId=pi) == []  # This adapter runs with --no-skills.


def test_engine_switch(refresh_context=False):
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory)
        with running(home) as rpc:
            config = custom(rpc('snapshot')['settings'])
            proof = rpc('connect_agent', **config)
            rpc('complete_setup', **dict(config, name='小满', connection=proof))
            old = rpc('snapshot')
            other = rpc('agent_create', name='测试员')['id']
            # Two inputs actually run using the original native ACP session.
            rpc('chat', id='first', text='permission check')

            def approval(previous=None):
                state = rpc('snapshot')
                if state['error']:
                    # Include failures from the disposable ACP peer before cleanup.
                    logs = [path.read_text(errors='replace')[-2000:] for path in home.rglob('engine.log')]
                    raise AssertionError('\n'.join([state['error'], *logs]))
                return next((p for p in state['approvals'] if p['status'] == 'pending' and p['id'] != previous), None)

            first = until(approval, 'first turn reached live approval', 10)
            rpc('chat', id='second', text='permission check renamed' if refresh_context else 'permission check')
            config = dict(old['settings'], acp_name='New local engine', acp_model='test')
            assert rpc('engine_models', **config) == [
                dict(id='test', provider='', label='Test', efforts=[])]
            rejected(rpc, 'switch_engine', **dict(config, acp_command=str(home / 'missing')))
            assert rpc('snapshot')['settings'] == old['settings']
            rpc('switch_engine', **dict(config, name='ignored'))
            current = rpc('snapshot')
            assert current['settings'] == config
            assert current['pi_session'] != old['pi_session']
            assert rpc('snapshot', agentId=other)['settings']['acp_name'] == 'Local fixture'
            rejected(rpc, 'rename_agent', name='测试员')
            rejected(rpc, 'rename_agent', name='错误', mascot='ray', tint='bad')
            assert rpc('snapshot')['settings'] == config
            rpc('rename_agent', name='小满 · 工作中', mascot='ray', tint='#83b9dd85')
            assert rpc('snapshot')['settings'] == dict(config, name='小满 · 工作中')
            if not refresh_context:
                rpc('rename_agent', name='小满')
            saved = rpc('snapshot')
            agents = {a['id']: a for a in saved['agents']}
            main = agents[saved['main_agent_id']]
            assert (main['mascot'], main['tint']) == ('ray', '#83b9dd85')
            assert not agents[other]['mascot'] and not agents[other]['tint']
            # Let the adapter finish while the daemon is persisting the approval.
            # A late abort for the second input must not discard the first reply.
            with closing(sqlite3.connect(home / 'jelli.sqlite', check_same_thread=False)) as lock:
                lock.execute('BEGIN IMMEDIATE')
                release = threading.Timer(0.5, lock.rollback)
                release.start()
                try:
                    rpc('approval', id=first['id'], decision='decline')
                finally:
                    release.join()
            rpc('approval', id=until(lambda: approval(first['id']), 'queued turn reached approval', 12)['id'], decision='decline')
            until(lambda: rpc('snapshot')['main_status'] == 'idle', 'queued turn settled', 10)
            if refresh_context:
                rpc('rename_agent', name='小满')
            replies = {m['id']: m['text'] for m in rpc('snapshot')['messages'] if m['id'].startswith('reply:')}
            assert replies == {'reply:first': 'False:reject_once', 'reply:second': 'True:reject_once'}, replies
        with running(home) as rpc:
            assert rpc('snapshot')['settings'] == config
            restored = rpc('snapshot')
            main = next(a for a in restored['agents'] if a['id'] == restored['main_agent_id'])
            assert (main['mascot'], main['tint']) == ('ray', '#83b9dd85')
            rpc('chat', id='third', text='permission check')
            rpc('approval', id=until(approval, 'new engine approval', 12)['id'], decision='decline')
            until(lambda: rpc('snapshot')['main_status'] == 'idle', 'new turn settled', 10)
            assert rpc('snapshot')['messages'][-1]['text'] == 'False:reject_once'


def test_upgrade(previous_daemon):
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        env = {**os.environ, 'JELLI_HOME': folder}

        def ensure():
            return subprocess.run([DAEMON, 'ensure'], env=env, capture_output=True, text=True, timeout=15)

        with running(home, previous_daemon) as rpc:
            old = rpc('snapshot')
            assert 'setup' not in old and old['settings']['kernel'] == 'wuu'
            original_endpoint = (home / 'endpoint.json').read_bytes()
            rpc('settings', **custom(old['settings']))
            rpc('chat', id='in-flight', text='permission check')
            approval = until(lambda: next((a for a in rpc('snapshot')['approvals']
                                           if a['status'] == 'pending'), None), 'old approval', 10)
            busy = ensure()
            assert busy.returncode and '重试启动' in busy.stderr, busy
            assert (home / 'endpoint.json').read_bytes() == original_endpoint
            assert rpc('snapshot')['approvals'][-1]['id'] == approval['id']
            rpc('approval', id=approval['id'], decision='decline')
            until(lambda: rpc('snapshot')['main_status'] == 'idle', 'old turn settled', 10)
            rpc('settings', **old['settings'])

            try:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    starts = [pool.submit(ensure), pool.submit(ensure)]
                    for start in starts:
                        result = start.result()
                        assert result.returncode == 0, result.stderr
                new_endpoint = (home / 'endpoint.json').read_bytes()
                assert new_endpoint != original_endpoint
                view = rpc('snapshot')
                assert view['setup'] == 'migration' and view['main_agent_id'] == old['main_agent_id']
                assert view['messages'][-1]['text'] == 'False:reject_once'
                assert ensure().returncode == 0
                assert (home / 'endpoint.json').read_bytes() == new_endpoint
            finally:
                rpc('daemon_exit')
                def stopped():
                    try:
                        rpc('snapshot')
                    except ValueError:
                        return True
                    return False
                until(stopped, 'temporary daemon exit', 5)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previous-daemon', type=Path, help='also exercise hot upgrade from the previous release')
    options = parser.parse_args()
    test_profile_avatars()
    test_manual_creation()
    test_creation_models()
    test_multiple_connections()
    test_setup()
    test_engine_switch()
    test_engine_switch(refresh_context=True)
    print('PASS per-agent switch, failed handshake, in-flight and queued turns, restart and fresh session')
    print('PASS first connection, pending legacy migration, preserved history and queued handoff after restart')
    if options.previous_daemon:
        test_upgrade(options.previous_daemon)
        print('PASS busy legacy daemon retained; two concurrent launches upgrade only when idle')
