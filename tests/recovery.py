#!/usr/bin/env python3
"""Exercise the real daemon with deterministic protocol faults, without model calls."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time
import unittest
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
BINARY = ROOT / 'target/debug/personal-daemon'
LOCAL_RPC = urllib.request.build_opener(urllib.request.ProxyHandler({}))

FAKE_CODEX = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
home = pathlib.Path(os.environ['PERSONAL_HOME'])
mode = (home/'codex-mode').read_text()
def emit(v): print(json.dumps(v), flush=True)
for line in sys.stdin:
 v=json.loads(line); method=v.get('method')
 if method=='initialize': emit({'id':v['id'],'result':{}})
 elif method in ('thread/start','thread/resume'):
  emit({'id':v['id'],'result':{'sandbox':{'type':'readOnly'},'approvalsReviewer':'user','approvalPolicy':'on-request','thread':{'id':'fixture-thread'}}})
 elif method=='turn/start':
  with (home/'effects.txt').open('a') as f: f.write('effect\n')
  if mode=='lose-receipt': sys.exit(0)
  if mode=='hold-before-id': continue
  emit({'id':v['id'],'result':{'turn':{'id':'fixture-turn'}}})
  if mode=='complete':
   emit({'method':'item/completed','params':{'item':{'type':'agentMessage','text':'FIXTURE_OK'}}})
   emit({'method':'turn/completed','params':{'turn':{'status':'completed'}}})
 elif method=='turn/interrupt':
  emit({'id':v['id'],'result':{}})
  emit({'method':'turn/completed','params':{'turn':{'status':'interrupted'}}})
'''
FAKE_PI = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
home=pathlib.Path(os.environ['PERSONAL_HOME'])
p=home/'pi-launches'; n=int(p.read_text())+1 if p.exists() else 1; p.write_text(str(n))
mode=(home/'pi-mode').read_text()
def emit(v): print(json.dumps(v),flush=True)
for line in sys.stdin:
 v=json.loads(line)
 with (home/'pi-input.jsonl').open('a') as f: f.write(json.dumps({'launch':n,**v})+'\n')
 if n==1 and mode=='connect-stall': continue
 if v.get('type')=='get_state': emit({'id':'state','type':'response','success':True,'data':{}})
 elif v.get('type')=='prompt':
  if n==1 and mode=='turn-stall':
   emit({'type':'response','command':'prompt','success':True})
   emit({'type':'message_start','message':{'role':'assistant'}})
   emit({'type':'message_update','assistantMessageEvent':{'type':'text_delta','delta':'partial'}})
   continue
  emit({'id':v.get('id'),'type':'response','command':'prompt','success':True,'data':{'disposition':'handled'}})
 elif v.get('type')=='abort' and not (n==1 and mode=='turn-stall'):
  emit({'type':'response','command':'abort','success':True})
  emit({'type':'agent_settled','aborted':True})
'''

class Recovery(unittest.TestCase):
 def setUp(self):
  (ROOT/'.local').mkdir(exist_ok=True)
  self.home=Path(tempfile.mkdtemp(prefix='recovery-',dir=ROOT/'.local'))
  self.process=None
  self.log=(self.home/'daemon.log').open('a')
  for name,source in [('fake-pi',FAKE_PI),('fake-codex',FAKE_CODEX)]:
   path=self.home/name;path.write_text(source);path.chmod(0o700)
  (self.home/'pi-mode').write_text('normal')
  (self.home/'codex-mode').write_text('lose-receipt')
  self.env=dict(os.environ,PERSONAL_HOME=str(self.home),PERSONAL_PI=str(self.home/'fake-pi'),PERSONAL_CODEX=str(self.home/'fake-codex'))
  print('Evidence:',self.home,flush=True)
 def start(self):
  (self.home/'endpoint.json').unlink(missing_ok=True)
  self.process=subprocess.Popen([str(BINARY)],env=self.env,stdout=self.log,stderr=self.log)
  self.wait(lambda: (self.home/'endpoint.json').exists())
 def stop(self):
  if self.process:
   self.process.terminate();self.process.wait(timeout=5);self.process=None
 def tearDown(self): self.stop();self.log.close()
 def rpc(self,method,args=None):
  ep=json.loads((self.home/'endpoint.json').read_text())
  req=urllib.request.Request('http://'+ep['address']+'/rpc',data=json.dumps({'method':method,'args':args or {}}).encode(),headers={'Authorization':'Bearer '+ep['token']})
  with LOCAL_RPC.open(req,timeout=3) as response:
   body=json.load(response)
  if 'error' in body: raise RuntimeError(body['error'])
  return body['result']
 def wait(self,predicate,timeout=5):
  end=time.monotonic()+timeout
  while time.monotonic()<end:
   value=predicate()
   if value:return value
   time.sleep(.05)
  self.fail('Timed out; evidence: '+str(self.home))
 def snapshot(self): return self.rpc('snapshot')
 def task(self): return self.snapshot()['tasks'][0]
 def dispatch(self): return self.rpc('task_start',{'title':'Fault fixture','goal':'Write fixture marker'})
 def effects(self): return (self.home/'effects.txt').read_text().splitlines()
 def assert_locked(self,tid):
  with self.assertRaises(RuntimeError):self.rpc('task_continue',{'id':tid,'goal':'Do not replay'})
  with self.assertRaises(RuntimeError):self.dispatch()
 def inputs(self):
  return [json.loads(line) for line in (self.home/'pi-input.jsonl').read_text().splitlines()]
 def recovered_prompt(self):
  self.wait(lambda:self.snapshot()['main_status']=='idle')
  self.rpc('chat',{'id':'new-input','text':'New request'})
  self.wait(lambda:any(v.get('id')=='new-input' for v in self.inputs()))
  self.wait(lambda:self.snapshot()['main_status']=='idle')

 def test_lost_receipt_is_unknown_and_never_replayed(self):
  self.start();tid=self.dispatch()['id']
  self.wait(lambda:self.task()['status'] in ('unknown','failed'))
  self.assertEqual(self.effects(),['effect'])
  self.assertEqual(self.task()['status'],'unknown')
  self.assert_locked(tid)
  self.stop();self.start();self.assert_locked(tid)
  self.assertEqual(self.effects(),['effect'])

 def test_unknown_holds_directory_after_daemon_restart(self):
  (self.home/'codex-mode').write_text('hold-running');self.start();tid=self.dispatch()['id']
  self.wait(lambda:self.task()['status']=='running');self.stop();self.start()
  self.assertEqual(self.task()['status'],'unknown');self.assert_locked(tid)
  self.assertEqual(self.effects(),['effect'])

 def test_stop_before_turn_ack_keeps_uncertainty(self):
  (self.home/'codex-mode').write_text('hold-before-id');self.start();tid=self.dispatch()['id']
  self.wait(lambda:(self.home/'effects.txt').exists());self.rpc('task_stop',{'id':tid})
  self.wait(lambda:self.task()['status'] in ('unknown','cancelled'))
  self.assertEqual(self.task()['status'],'unknown');self.assert_locked(tid)
  self.assertEqual(self.effects(),['effect'])

 def test_connect_stall_can_be_reconnected(self):
  (self.home/'pi-mode').write_text('connect-stall');self.start()
  self.wait(lambda:(self.home/'pi-input.jsonl').exists())
  self.rpc('main_stop');self.wait(lambda:self.snapshot()['main_status']=='stopping')
  self.rpc('main_restart');self.recovered_prompt()
  self.assertEqual((self.home/'pi-launches').read_text(),'2')

 def test_busy_stop_reconnect_preserves_unknown_input(self):
  (self.home/'pi-mode').write_text('turn-stall');self.start()
  self.wait(lambda:self.snapshot()['main_status']=='idle')
  self.rpc('chat',{'id':'uncertain-input','text':'May have already acted'})
  self.wait(lambda:any(v.get('id')=='uncertain-input' for v in self.inputs()))
  self.rpc('main_stop');self.wait(lambda:self.snapshot()['main_status']=='stopping')
  self.rpc('main_restart');self.recovered_prompt()
  self.assertEqual(sum(v.get('id')=='uncertain-input' for v in self.inputs()),1)
  with sqlite3.connect(self.home/'personal.sqlite') as db:
   data=json.loads(db.execute('select body from state').fetchone()[0])
  self.assertEqual(next(q['status'] for q in data['pending'] if q['id']=='uncertain-input'),'unknown')
  self.assertEqual(next(m['status'] for m in data['snapshot']['messages'] if m['id']=='uncertain-input'),'interrupted')

 def test_successful_task_can_continue_and_run_once_per_revision(self):
  (self.home/'codex-mode').write_text('complete');self.start();tid=self.dispatch()['id']
  self.wait(lambda:self.task()['status']=='review')
  self.rpc('task_continue',{'id':tid,'goal':'A new explicit request'})
  self.wait(lambda:self.task()['status']=='review' and self.task()['revision']==2)
  self.assertEqual(self.effects(),['effect','effect'])

 def test_stop_timeout_exposes_error_then_reconnects(self):
  (self.home/'pi-mode').write_text('turn-stall');self.start()
  self.wait(lambda:self.snapshot()['main_status']=='idle')
  self.rpc('chat',{'id':'uncertain-input','text':'Pending reply'})
  self.wait(lambda:any(v.get('id')=='uncertain-input' for v in self.inputs()))
  self.rpc('main_stop')
  self.wait(lambda:self.snapshot()['main_status']=='error',timeout=13)
  self.assertIn('未确认停止',self.snapshot()['error'])
  self.rpc('main_restart');self.recovered_prompt()
  self.assertEqual(sum(v.get('id')=='uncertain-input' for v in self.inputs()),1)

 def test_connection_timeout_is_recoverable(self):
  (self.home/'pi-mode').write_text('connect-stall');self.start()
  self.wait(lambda:self.snapshot()['main_status']=='error',timeout=18)
  self.assertIn('连接超时',self.snapshot()['error'])
  self.rpc('main_restart');self.recovered_prompt()

 def test_old_failed_receipt_is_migrated_conservatively(self):
  self.start();tid=self.dispatch()['id']
  self.wait(lambda:self.task()['status'] in ('unknown','failed'));self.stop()
  with sqlite3.connect(self.home/'personal.sqlite') as db:
   data=json.loads(db.execute('select body from state').fetchone()[0])
   data.pop('unconfirmed_turns',None)
   data['snapshot']['tasks'][0]['status']='failed'
   db.execute('update state set body=?',(json.dumps(data),))
  self.start();self.assertEqual(self.task()['status'],'unknown');self.assert_locked(tid)
  self.assertEqual(self.effects(),['effect'])

if __name__=='__main__': unittest.main()
