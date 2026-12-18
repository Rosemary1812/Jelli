"""Run the real scheduler across a minute boundary with an isolated Pi protocol fixture."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
import time

from agent_workspace import ROOT, until
from local_setup import custom, running

PI = """#!/usr/bin/env python3
import json, os, sys
for line in sys.stdin:
    msg = json.loads(line)
    if msg['type'] == 'get_state':
        print(json.dumps({'type':'response','id':'state','success':True}), flush=True)
    elif msg['type'] == 'prompt':
        text = os.environ['PERSONAL_PERMISSION_MODE'] + '/' + msg['message'].splitlines()[-1]
        print(json.dumps({'type':'message_end','message':{'role':'assistant','content':text}}), flush=True)
        print(json.dumps({'type':'agent_settled'}), flush=True)
"""


def run():
    (ROOT / '.local').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='test-routines-', dir=ROOT / '.local') as tmp:
        home = Path(tmp)
        pi = home / 'pi'
        pi.write_text(PI)
        pi.chmod(0o700)
        with running(home) as rpc:
            cfg = custom(rpc('snapshot')['settings'])
            proof = rpc('connect_agent', **cfg)
            rpc('complete_setup', **{**cfg, 'name': '调度验证', 'connection': proof})
            settings = {**cfg, 'name': '调度验证', 'kernel': 'pi', 'pi_path': str(pi)}
            rpc('settings', **settings)
            broken = rpc('agent_create', name='内核缺失', kernel='pi')['id']
            rpc('settings', **{**settings, 'agentId': broken, 'name': '内核缺失',
                               'pi_path': str(home / 'missing-pi')})
            due = datetime.now(timezone.utc) + timedelta(seconds=70)
            plan = dict(title='定时执行', prompt='fixture', frequency='daily',
                        time=due.strftime('%H:%M'), timezone='UTC')
            rid = rpc('routine_create', **plan)['id']
            failed = rpc('routine_create', agentId=broken, **plan)['id']
            weekly = {**plan, 'frequency': 'weekly', 'weekdays': [due.isoweekday()]}
            paused = rpc('routine_create', **weekly)['id']
            rpc('routine_set_enabled', id=paused, enabled=False)
            # The current conversation is now full, but these schedules were created under ask.
            rpc('set_permission', mode='full')

            def result():
                return next((m for m in rpc('snapshot')['messages']
                             if m['id'].startswith('reply:routine:' + rid)), None)

            reply = until(result, 'scheduled engine response', 85)
            assert reply['text'] == 'ask/fixture', reply
            until(lambda: rpc('snapshot', agentId=broken)['main_status'] == 'error',
                  'missing engine failure', 8)
            view = rpc('snapshot', agentId=broken)
            assert '启动 pi 内核失败' in view['error']
            assert not view['messages']
            assert view['routines'][0]['id'] == failed
            assert 'failed' in view['routines'][0]['history'][0]
            before = rpc('snapshot')['messages']
            assert len([m for m in before if rid in m['id']]) == 1
            assert all(paused not in m['id'] for m in before)
        with running(home) as rpc:
            time.sleep(6)  # Allow a complete scheduler poll after recovery.
            assert rpc('snapshot')['messages'] == before
            plans = rpc('routine_list')
            assert [(r['id'], r['enabled']) for r in plans] == [(rid, True), (paused, False)]
            assert not rpc('snapshot', agentId=broken)['messages']
    print('PASS real minute, creation permission ceiling, paused weekly, kernel failure, restart without replay')


if __name__ == '__main__':
    run()
