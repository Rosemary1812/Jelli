"""Verify machine-wide connections and engine-reported usage using an isolated real daemon and an ACP test peer."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

from agent_workspace import ROOT, connect_assistant, until
from local_setup import rejected, running


def turn(rpc, turn_id, disable=None):
    rpc('chat', id=turn_id, text='permission check')
    approval = until(lambda: next((p for p in rpc('snapshot')['approvals'] if p['status'] == 'pending'), None),
                     'ACP permission', 10)
    if disable:
        rpc('set_engine_enabled', id=disable, enabled=False)
        rejected(rpc, 'diagnose_local_engine', id=disable)
    rpc('approval', id=approval['id'], decision='decline')
    until(lambda: rpc('snapshot')['main_status'] == 'idle', 'finished turn', 10)


def test():
    with TemporaryDirectory() as tmp:
        home = Path(tmp)
        program = home / 'acp peer'
        profile = dict(id='', name='Local peer', command=str(program),
                       args=[str(ROOT / 'tests/acp.py'), 'fixture'], model='test')
        with patch.dict(os.environ, {'TIDEPOOL_FIXTURE_USAGE': '1'}), running(home) as rpc:
            original = rpc('snapshot')['settings']
            assert rpc('local_usage') == []
            rejected(rpc, 'save_local_engine', **{**profile, 'args': '--wrong'})
            rejected(rpc, 'save_local_engine', **{**profile, 'command': '  '})
            key = rpc('save_local_engine', **profile)
            assert key == rpc('save_local_engine', **profile)
            rejected(rpc, 'save_local_engine', **{**profile, 'args': []})
            assert rpc('snapshot')['settings'] == original
            lookup = lambda: next(p for p in rpc('local_engines') if p['id'] == key)
            assert not lookup()['detected']
            rejected(rpc, 'diagnose_local_engine', id=key)
            program.symlink_to(sys.executable)
            assert lookup()['detected'] and lookup()['path'] == str(program)
            rpc('diagnose_local_engine', id=key)
            assert rpc('snapshot')['setup'] == 'new'
            cfg = {**original, 'kernel':'custom', 'acp_name':profile['name'], 'acp_args':profile['args'],
                   'acp_command':profile['command'], 'acp_model':profile['model']}
            connect_assistant(rpc, cfg, '小满')
            turn(rpc, 'reported')
            first, = rpc('local_usage')
            assert (first['engine'], first['input'], first['output'], first['total'], first['scope']) == ('自定义 ACP · Local peer', '15', '0', '15', 'turn')
            turn(rpc, 'resumed', disable=key)
            assert not lookup()['enabled']
            rejected(rpc, 'engine_models', **cfg)
            rejected(rpc, 'engine_metadata', id=key)
            usage = rpc('local_usage')
            assert sorted((r['total'], r['scope']) for r in usage) == [('15', 'turn'), ('15', 'unconfirmed')]
        with running(home) as rpc:
            saved, = (p for p in rpc('local_engines') if p['kernel'] == 'custom')
            assert (saved['id'], saved['args'], saved['model']) == (key, profile['args'], 'test')
            assert rpc('local_usage') == usage
            assert not saved['enabled']
            rejected(rpc, 'connect_agent', **cfg)
            rpc('set_engine_enabled', id=key, enabled=True)
            rpc('diagnose_local_engine', id=key)
            rpc('save_local_engine', **{**profile, 'id': key, 'name': 'Updated'})
            assert rpc('snapshot')['settings']['acp_name'] == 'Local peer'
            turn(rpc, 'unreported')
            assert sorted((r['input'], r['output'], r['total']) for r in rpc('local_usage') if r['scope'] == 'turn') == [('', '', ''), ('15', '0', '15')]
    print('PASS machine discovery, rescan, successful and failed handshake, profile reuse, current agent isolation, reported zero, missing usage and daemon restart')


if __name__ == '__main__':
    test()
