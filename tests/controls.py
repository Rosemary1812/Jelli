#!/usr/bin/env python3
"""Real Codex interruption, per-directory exclusion, and approval forwarding."""
import json, os, pathlib, subprocess, time, urllib.request
ROOT=pathlib.Path(__file__).resolve().parent.parent
HOME=ROOT/'.local'/('controls-'+time.strftime('%Y%m%d-%H%M%S'));HOME.mkdir(parents=True)
env=dict(os.environ,PERSONAL_HOME=str(HOME),PERSONAL_EXTENSION=str(ROOT/'extensions/coordinator.mjs'))
env['PATH']='/Users/lulingxi/.local/share/fnm/node-versions/v22.23.2/installation/bin:'+env['PATH']
subprocess.check_call([str(ROOT/'target/debug/personal-daemon'), 'use-codex-login'],env=env)
log=open(HOME/'daemon.log','w');process=subprocess.Popen([str(ROOT/'target/debug/personal-daemon')],env=env,stdout=log,stderr=log)
def rpc(method,args=None):
 e=json.loads((HOME/'endpoint.json').read_text());r=urllib.request.Request('http://'+e['address']+'/rpc',data=json.dumps({'method':method,'args':args or {}}).encode(),headers={'Authorization':'Bearer '+e['token'],'Content-Type':'application/json'})
 v=json.load(urllib.request.urlopen(r,timeout=15))
 if 'error'in v:raise RuntimeError(v['error'])
 return v['result']
def wait(pred,seconds=100):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  s=rpc('snapshot')
  if pred(s):return s
  time.sleep(.5)
 raise AssertionError('Timed out: '+json.dumps({'tasks':[(t['status'],t['error'])for t in s['tasks']],'approvals':s['approvals']},ensure_ascii=False))
try:
 for _ in range(100):
  if (HOME/'endpoint.json').exists():break
  time.sleep(.1)
 s=rpc('snapshot');cfg=s['settings'];cfg.update(provider='openai-codex',model='gpt-6.1-terra');rpc('settings',cfg)
 tid=rpc('task_start',{'title':'取消验证','goal':'请用终端执行 sleep 30，结束后只回复 SLEPT。不要修改任何文件。'})['id']
 wait(lambda s:bool(s['tasks'][0]['turn']))
 try:rpc('task_start',{'title':'并发写入','goal':'不要执行，这是排他验证。'})
 except RuntimeError as e:assert '已有执行中' in str(e)
 else:raise AssertionError('Concurrent directory writer was accepted')
 rpc('task_stop',{'id':tid});wait(lambda s:s['tasks'][0]['status']=='cancelled')
 print('PASS real turn interruption and workspace exclusion',flush=True)
 goal='审批界面联调。请用 exec_command 工具，sandbox_permissions=require_escalated，运行 /usr/bin/true。justification 写“允许执行无副作用的 true 以验证审批回传吗？” 如果被拒绝，不再请求，也不运行替代命令，只回复 APPROVAL_DECLINED。禁止修改文件。'
 tid=rpc('task_start',{'title':'审批拒绝验证','goal':goal})['id']
 s=wait(lambda s:any(a['task_id']==tid and a['status']=='pending'for a in s['approvals']))
 approval=next(a for a in s['approvals']if a['task_id']==tid and a['status']=='pending')
 assert approval['method']=='item/commandExecution/requestApproval'
 assert 'true' in approval['detail']
 rpc('approval',{'id':approval['id'],'decision':'decline'})
 s=wait(lambda s:any(t['id']==tid and t['status'] in ['review','completed']for t in s['tasks']))
 assert next(a for a in s['approvals']if a['id']==approval['id'])['status']=='decline'
 try:rpc('approval',{'id':approval['id'],'decision':'accept'})
 except RuntimeError:pass
 else:raise AssertionError('Stale approval reused')
 print('PASS native command approval forwarding, decline, stale decision rejection',flush=True)
 (ROOT/'docs/controls-result.json').write_text(json.dumps({'passed':True,'state_dir':str(HOME),'checks':['real turn interruption','workspace exclusion','native command approval','decline forwarding','stale approval rejection']},indent=2))
finally:
 try:rpc('shutdown');time.sleep(1);rpc('daemon_exit');process.wait(timeout=5)
 except Exception:process.terminate()
 log.close();print('Evidence:',HOME,flush=True)
