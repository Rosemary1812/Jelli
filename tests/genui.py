"""GenUI persistence, ownership, version and replay checks against the real daemon."""
import json
import unittest
import urllib.request
from recovery import Recovery
from local_setup import LOCAL_RPC, custom

class GenUI(Recovery):
 def start_workspace(self):
  self.start()
  settings=custom(self.snapshot()['settings'])
  proof=self.rpc('connect_agent',settings)
  self.rpc('complete_setup',{**settings,'name':'小满','connection':proof})

 def test_genui_lifecycle(self):
  self.start_workspace()
  view=self.snapshot(); aid=view['selected_agent_id']
  self.rpc('settings',dict(view['settings'],kernel='pi'))
  created=self.rpc('present_ui',dict(title='Budget',html='<input value="2">',state={'n':2}))
  pid=created['ui_id']
  before=self.snapshot()['messages'][-1]
  self.stop(); self.start()
  self.assertEqual(self.snapshot()['messages'][-1],before)
  other=self.rpc('agent_create',dict(name='Other',duty='Other',kernel='pi'))['id']
  event=dict(ui_id=pid,revision=1,event_id='event1',action='calculate',data={'n':7})
  with self.assertRaises(RuntimeError): self.rpc('ui_submit',dict(event,agentId=other))
  self.rpc('ui_submit',event)
  self.rpc('ui_submit',event)
  with self.assertRaises(RuntimeError): self.rpc('ui_submit',dict(event,event_id='event2'))
  after=self.snapshot()
  self.assertFalse(any(m['text'] and m['id']=='ui-event-event1' for m in after['messages']))
  page=json.loads(next(c for m in after['messages'] for c in m['content'] if c['id']==pid)['data'])
  self.assertEqual(page['state'],{'n':7})
  self.assertEqual(page['submitted_id'],'event1')
  self.stop(); self.start()
  self.rpc('ui_submit',event)
  with self.assertRaises(RuntimeError): self.rpc('ui_submit',dict(event,event_id='after-restart'))
  updated=self.rpc('present_ui',dict(ui_id=pid,title='Budget 2',html='<p>Updated</p>',state={'n':7}))
  self.assertEqual(updated['messageId'],created['messageId'])
  self.assertEqual(updated['revision'],2)
  with self.assertRaises(RuntimeError): self.rpc('ui_submit',dict(event,event_id='event2'))
  self.stop(); self.start()
  self.rpc('ui_submit',dict(event,event_id='event2',revision=2))
  self.assertFalse(any(m['text'] and m['id']=='ui-event-event2' for m in self.snapshot()['messages']))

 def test_genui_validation_and_expired_session(self):
  self.start_workspace()
  for fields in [dict(title='',html='x'),dict(title='x',html='x'*262145),dict(title='x',html='x',state='x'*24577),dict(title='x',html='x',ui_id='../escape'),dict(title='x',html='x',host='shell')]:
   with self.assertRaises(RuntimeError): self.rpc('present_ui',fields)
  created=self.rpc('present_ui',dict(title='Old session',html='<p>Old</p>'))
  view=self.snapshot()
  self.rpc('settings',dict(view['settings'],kernel='pi'))
  with self.assertRaises(RuntimeError): self.rpc('ui_submit',dict(ui_id=created['ui_id'],revision=1,event_id='expired',action='save',data={}))
  with self.assertRaises(RuntimeError): self.rpc('present_ui',dict(ui_id=created['ui_id'],title='Old',html='x'))

 def test_genui_engine_cannot_confirm(self):
  script=self.home/'fake-pi'
  script.write_text(script.read_text().replace("mode=(home/'pi-mode').read_text()", "(home/'engine-token').write_text(os.environ['PERSONAL_ENGINE_TOKEN'])\nmode=(home/'pi-mode').read_text()"))
  self.start_workspace()
  view=self.snapshot()
  self.rpc('settings',dict(view['settings'],kernel='pi'))
  self.rpc('chat',dict(id='start-engine',text='Initialize'))
  self.wait(lambda:(self.home/'engine-token').exists())
  endpoint=json.loads((self.home/'endpoint.json').read_text())
  def engine(method,args):
   req=urllib.request.Request('http://'+endpoint['address']+'/rpc',data=json.dumps({'method':method,'args':args}).encode(),headers={'Authorization':'Bearer '+(self.home/'engine-token').read_text()})
   return json.load(LOCAL_RPC.open(req,timeout=3))
  other=self.rpc('agent_create',dict(name='Other',duty='Other',kernel='pi'))['id']
  created=engine('present_ui',dict(agentId=other,title='Bound owner',html='<p>Owned</p>'))['result']
  content=next(c for m in self.snapshot()['messages'] for c in m['content'] if c['id']==created['ui_id'])
  self.assertEqual(content['agent_id'],view['selected_agent_id'])
  rejected=engine('ui_submit',dict(ui_id=created['ui_id'],revision=1,event_id='forged',action='save',data={}))
  self.assertIn('error',rejected)

if __name__=='__main__':
 suite=unittest.TestSuite(GenUI(name) for name in ['test_genui_lifecycle','test_genui_validation_and_expired_session','test_genui_engine_cannot_confirm'])
 result=unittest.TextTestRunner(verbosity=2).run(suite)
 raise SystemExit(not result.wasSuccessful())
