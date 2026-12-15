#!/usr/bin/env python3
"""Real Pi + Codex acceptance. Uses a separate state directory and tiny fixture."""
import json, os, pathlib, subprocess, time, urllib.request, uuid
ROOT = pathlib.Path(__file__).resolve().parent.parent
HOME = ROOT / '.local' / ('acceptance-' + time.strftime('%Y%m%d-%H%M%S'))
HOME.mkdir(parents=True)
env = dict(os.environ, PERSONAL_HOME=str(HOME), PERSONAL_EXTENSION=str(ROOT/'extensions/coordinator.mjs'))
env['PATH'] = '/Users/lulingxi/.local/share/fnm/node-versions/v22.23.2/installation/bin:' + env['PATH']
subprocess.check_call([str(ROOT/'target/debug/personal-daemon'), 'use-codex-login'],env=env)
log = open(HOME/'daemon.log','w')
process = subprocess.Popen([str(ROOT/'target/debug/personal-daemon')],env=env,stdout=log,stderr=log)
def rpc(method,args=None):
    endpoint=json.loads((HOME/'endpoint.json').read_text())
    req=urllib.request.Request('http://'+endpoint['address']+'/rpc',data=json.dumps({'method':method,'args':args or {}}).encode(),headers={'Authorization':'Bearer '+endpoint['token'],'Content-Type':'application/json'})
    value=json.load(urllib.request.urlopen(req,timeout=15))
    if 'error' in value:raise RuntimeError(value['error'])
    return value['result']
def wait(predicate, timeout=180):
    until=time.monotonic()+timeout
    while time.monotonic()<until:
        state=rpc('snapshot')
        if predicate(state):return state
        time.sleep(1)
    raise AssertionError('Timed out: '+json.dumps({'main':state['main_status'],'error':state['error'],'tasks':[(t['title'],t['status'],t['error']) for t in state['tasks']]},ensure_ascii=False))
def chat(text,reply=''):
    mid=str(uuid.uuid4());rpc('chat',{'id':mid,'text':text,'replyTo':reply});return mid
try:
    for _ in range(50):
        if (HOME/'endpoint.json').exists():break
        time.sleep(.1)
    state=rpc('snapshot');session=state['pi_session'];settings=state['settings'];settings.update(provider='openai-codex',model='gpt-6.1-terra');rpc('settings',settings)
    wait(lambda s:s['main_status']=='idle',30)
    greeting=chat('只回复 PERSONAL_CONNECTED。')
    state=wait(lambda s:any(m['role']=='assistant' and 'PERSONAL_CONNECTED' in m['text'] for m in s['messages']) and s['main_status']=='idle')
    print('PASS Pi real prompt and settled',flush=True)
    workspace=pathlib.Path(settings['workspace'])
    (workspace/'calculator.py').write_text('def add(a, b):\n    return a - b\n')
    (workspace/'test_calculator.py').write_text('from calculator import add\nassert add(2, 3) == 5\nassert add(-2, 3) == 1\nprint("FIXTURE_OK")\n')
    task_prompt=chat('请派发 Codex 修复当前项目 calculator.py 的 add 函数，并运行 python3 test_calculator.py 验证。只操作这两个测试文件。收到报告后检查并接受结果，告诉我验证情况。')
    state=wait(lambda s:len(s['tasks'])==1,100)
    task=state['tasks'][0];tid=task['id'];print('PASS main assistant dispatched Codex',flush=True)
    state=wait(lambda s:s['tasks'][0]['status']=='completed' and s['main_status']=='idle',240)
    task=state['tasks'][0];assert task['session'];assert task['review'];assert 'FIXTURE_OK' in task['trace'] or 'FIXTURE_OK' in task['result']
    result=subprocess.check_output(['python3','test_calculator.py'],cwd=workspace,text=True);assert 'FIXTURE_OK' in result
    print('PASS Codex edit, test, durable delivery and main review',flush=True)
    old_session=task['session']
    rpc('task_continue',{'id':tid,'goal':'再次运行 python3 test_calculator.py，不修改文件，回复验证结果。'})
    state=wait(lambda s:s['tasks'][0]['revision']==2 and s['tasks'][0]['status']=='completed' and s['main_status']=='idle',180)
    assert state['tasks'][0]['session']==old_session
    print('PASS Codex native session resume',flush=True)
    memory = rpc('memory_read')
    rpc('memory_update', {'revision': memory['revision'], 'content': memory['content']+'\n- 测试偏好：简洁中文\n'})
    reply_id=chat('只回复 QUOTE_OK。',greeting)
    state=wait(lambda s:any(m['role']=='assistant' and 'QUOTE_OK' in m['text'] for m in s['messages']) and s['main_status']=='idle')
    assert next(m for m in state['messages'] if m['id']==reply_id)['reply_to']==greeting
    rpc('chat',{'id':reply_id,'text':'只回复 QUOTE_OK。','replyTo':greeting})
    assert len([m for m in rpc('snapshot')['messages'] if m['id']==reply_id])==1
    print('PASS quote relation and send deduplication',flush=True)
    rpc('daemon_exit');process.wait(timeout=5)
    process=subprocess.Popen([str(ROOT/'target/debug/personal-daemon')],env=env,stdout=log,stderr=log)
    time.sleep(1)
    state=wait(lambda s:s['main_status']=='idle',30)
    assert state['pi_session']==session and len(state['tasks'])==1 and len(state['memories'])==1
    mid=chat('这是恢复测试，请只回复 RESUMED。')
    wait(lambda s:any(m['role']=='assistant' and 'RESUMED' in m['text'] for m in s['messages']) and s['main_status']=='idle')
    print('PASS daemon restart, Pi resume, messages/tasks/memory persistence',flush=True)
    report={'passed':True,'state_dir':str(HOME),'pi_session':session,'codex_session':old_session,'task_id':tid,'checks':['Pi prompt','Codex dispatch','fixture edit and tests','coordinator delivery/review','Codex resume','quote and deduplication','Pi restart/resume','SQLite persistence']}
    (ROOT/'docs/acceptance-result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
finally:
    try:rpc('shutdown');time.sleep(1);rpc('daemon_exit');process.wait(timeout=5)
    except Exception:process.terminate()
    log.close()
    print('Evidence:',HOME,flush=True)
