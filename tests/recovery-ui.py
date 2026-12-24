#!/usr/bin/env python3
"""Native NSH interaction against the real daemon, with fault-injected Pi only."""
from contextlib import contextmanager
import os
import subprocess
from recovery import Recovery, ROOT


@contextmanager
def stalled_pi(mode):
    probe = Recovery()
    probe.setUp()
    try:
        (probe.home/'pi-mode').write_text(mode)
        probe.start()
        yield probe
    finally:
        probe.tearDown()


cli = os.environ.get('NSH_BIN', str(ROOT / 'toolchain/nsh/target/debug/nsh'))
with stalled_pi('connect-stall') as probe:
    probe.wait(lambda: (probe.home/'pi-input.jsonl').exists())
    subprocess.run([ROOT / "scripts/nsh-isolated", cli, 'test', 'app/Recovery.test.tsx'], cwd=ROOT, env=probe.env, check=True)
    probe.wait(lambda: any(v.get('type') == 'prompt' and v.get('message') == '重连后的新请求' for v in probe.inputs()))
    assert (probe.home/'pi-launches').read_text() == '2'
    print('PASS native reconnect button and a new prompt on the replacement Pi')

with stalled_pi('turn-stall') as probe:
    probe.wait(lambda: probe.snapshot()['main_status'] == 'idle')
    prompt = '帮我整理今天的项目进展。'
    probe.rpc('chat', {'id': 'active-message', 'text': prompt})
    probe.wait(lambda: any(m['text'] == 'partial' for m in probe.snapshot()['messages']))
    subprocess.run([ROOT / "scripts/nsh-isolated", cli, 'test', 'app/StopReply.test.tsx'], cwd=ROOT, env=probe.env, check=True)
    probe.wait(lambda: any(v.get('message') == '主聊天草稿' for v in probe.inputs()))
    commands = probe.inputs()
    assert sum(v.get('type') == 'abort' for v in commands) == 1
    assert [v['message'] for v in commands if v.get('type') == 'prompt'] == [prompt, '主聊天草稿']
    print('PASS stop with both drafts intact and send the main draft once after reconnect')
