"""Disconnect before/after dispatch and check the durable schedule result."""
import tempfile
from pathlib import Path

from agent_workspace import until, connect_assistant
from local_setup import running, custom

PEER = """#!/usr/bin/env python3
import json, sys
from pathlib import Path

for line in sys.stdin:
    event = json.loads(line)
    if event['type'] == 'get_state':
        attempts = Path('attempts')
        attempts.write_text(attempts.read_text() + 'x')
        mode = Path('mode').read_text()
        if mode == 'offline' or len(attempts.read_text()) == 1:
            sys.exit(1)
        print(json.dumps(dict(type='response', id='state', success=True)), flush=True)
    if event['type'] == 'prompt':
        if mode == 'lost':
            sys.exit(1)
        print(json.dumps(dict(type='message_end',message=dict(role='assistant',content='恢复成功'))))
        print(json.dumps(dict(type='agent_settled')), flush=True)
"""


def test_retry():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        pi = home / 'pi'
        pi.write_text(PEER)
        pi.chmod(0o700)
        with running(home) as rpc:
            settings = custom(rpc('snapshot')['settings'])
            connect_assistant(rpc, settings, '测试')
            rpc('settings', **dict(settings, name='测试', kernel='pi', workspace=tmp, pi_path=str(pi)))
            for mode, count in [('recover', 2), ('offline', 3), ('lost', 2)]:
                (home / 'mode').write_text(mode)
                (home / 'attempts').write_text('')
                plan = rpc('routine_create', title=mode, frequency='once', in_seconds=1, prompt='检查连接')
                def result():
                    return next((p for p in rpc('routine_list') if p['id'] == plan['id'] and p['last_result']), None)
                row = until(result, mode, 35)
                assert len(row['history']) == 1
                assert (home / 'attempts').read_text() == 'x' * count, row
                assert (row['last_result'] == '恢复成功') == (mode == 'recover'), row
                print(mode, row['history'], row['last_result'], flush=True)


if __name__ == '__main__':
    test_retry()
