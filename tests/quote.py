#!/usr/bin/env python3
"""Verify real assistant reply routing against the isolated UI fixture."""
import json, pathlib, subprocess, time, uuid
root=pathlib.Path(__file__).resolve().parent.parent
home=pathlib.Path((root/'.local/ui-fixture-path').read_text())
import os
env=dict(os.environ,JELLI_HOME=str(home))
def rpc(method,args=None):
    return json.loads(subprocess.check_output([str(root/'target/debug/jelli-daemon'),'rpc',method,json.dumps(args or {})],env=env))
before=rpc('snapshot'); ids={m['id'] for m in before['messages']}
mid=str(uuid.uuid4())
rpc('chat',dict(id=mid,text='这是一条界面引用回复测试，只回复 QUOTE_UI_OK。',replyTo='assistant-17'))
for _ in range(90):
    state=rpc('snapshot')
    answers=[m for m in state['messages'] if m['id'] not in ids and m['role']=='assistant' and m['status']=='sent']
    if answers and state['main_status']=='idle':
        assert all(m['reply_to']=='assistant-17' for m in answers), answers
        assert any('QUOTE_UI_OK' in m['text'] for m in answers), answers
        print('PASS real Pi answer retains quote relation; main conversation remains separate',flush=True)
        break
    time.sleep(1)
else:
    raise AssertionError('No settled answer: '+state['error'])
