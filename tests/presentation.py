"""Real daemon storage and recovery checks; no model account required."""
from legacy_workspace import write_legacy_workspace
import json
import sqlite3
import recovery
from local_setup import custom
import unittest

class Presentation(unittest.TestCase):
 setUp=recovery.Recovery.setUp
 tearDown=recovery.Recovery.tearDown
 start=recovery.Recovery.start
 stop=recovery.Recovery.stop
 rpc=recovery.Recovery.rpc
 wait=recovery.Recovery.wait
 def test_files_survive_restart_and_source_removal(self):
  self.start()
  source=self.home/'sample.gif'; source.write_bytes(b'GIF89a')
  old=self.rpc('snapshot')
  result=self.rpc('present_files',{'files':[{'path':str(source)}],'caption':'Gallery'})
  message=self.rpc('snapshot')['messages'][-1]
  content=message['content'][0]
  self.assertEqual(content['id'],result['presentationId'])
  self.assertEqual(content['agent_id'],old['selected_agent_id'])
  self.assertEqual(content['session'],old['pi_session'])
  stored=json.loads(content['data'])['files'][0]
  self.assertEqual(stored['kind'],'image')
  source.unlink(); self.stop(); self.start()
  self.assertEqual(self.rpc('snapshot')['messages'][-1],message)
  from pathlib import Path
  self.assertEqual(Path(stored['path']).read_bytes(),b'GIF89a')
  with self.assertRaises(RuntimeError): self.rpc('present_files',{'files':[{'path':str(source)}]})
  with self.assertRaises(RuntimeError): self.rpc('present_files',{'files':[]})
  self.assertEqual(len(self.rpc('snapshot')['messages']),len(old['messages'])+1)

 def test_pull_request_delivery_survives_restart(self):
  self.start()
  url = 'https://github.com/a-team/demo.test_v2/pull/42'
  title = 'Fix [preview](https://example.org)'
  before = self.rpc('snapshot')
  for bad in ('http://github.com/a/b/pull/1', 'https://github.com.evil/a/b/pull/1',
              'https://github.com/a/../pull/1', url + '?q=1', url + '#comment',
              url + '/files', url[:-2] + '0', url[:-2] + '01', url + ' '):
   with self.assertRaises(RuntimeError):
    self.rpc('present_pull_request', {'url':bad, 'title':title})
  for bad in ('   ', 'first\nsecond', 'a' * 4001):
   with self.assertRaises(RuntimeError):
    self.rpc('present_pull_request', {'url':url, 'title':bad})
  result = self.rpc('present_pull_request', {'url':url, 'title':' '+title+' '})
  messages = self.rpc('snapshot')['messages']
  self.assertEqual(len(messages), len(before['messages'])+1)
  message = messages[-1]
  content, = message['content']
  self.assertEqual(content['agent_id'], before['selected_agent_id'])
  self.assertEqual((content['id'], content['kind'], content['version']), (result['presentationId'], 'pull_request', 1))
  self.assertEqual(json.loads(content['data']), {'title':title, 'url':url})
  self.assertEqual(message['text'], r'[Fix \[preview\](https://example.org) · a-team/demo.test_v2#42]('+url+')')
  self.stop(); self.start()
  self.assertEqual(self.rpc('snapshot')['messages'][-1], message)

 def test_presented_attachment_keeps_origin_after_restart(self):
  self.start()
  folder=self.home/'attachments'/'group'; folder.mkdir(parents=True)
  original=folder/'input.gif'; original.write_bytes(b'GIF89a')
  alias=self.home/'alias.gif'; alias.symlink_to(original)
  result=self.home/'input.gif'; result.write_bytes(b'GIF89b')
  self.rpc('present_files',{'files':[{'path':str(alias)},{'path':str(result)}]})
  self.stop();self.start()
  content=self.rpc('snapshot')['messages'][-1]['content'][0]
  forwarded,generated=json.loads(content['data'])['files']
  self.assertEqual(forwarded['origin'],'attachment')
  self.assertNotIn('origin',generated)

 def test_rejects_partial_groups_fifo_and_keeps_old_text(self):
  import os
  self.start()
  good=self.home/'good.txt';good.write_text('original')
  fifo=self.home/'pipe';os.mkfifo(fifo)
  before=self.rpc('snapshot')['messages']
  for files in [[{'path':str(good)},{'path':str(self.home/'missing')}],[{'path':str(fifo)}]]:
   with self.assertRaises(RuntimeError): self.rpc('present_files',{'files':files})
  self.assertEqual(self.rpc('snapshot')['messages'],before)
  self.assertEqual(list((self.home/'presentations').iterdir()),[])
  self.stop()
  with sqlite3.connect(self.home/'jelli.sqlite') as db:
   state=json.loads(db.execute('select body from agents_workspace').fetchone()[0])
   member=state['members'][state['main']]
   member['messages'].append(dict(id='legacy',role='assistant',text='old readable text',reply_to='',status='sent',at='0'))
   write_legacy_workspace(db, state)
  self.start()
  restored=self.rpc('snapshot')['messages'][-1]
  self.assertEqual(restored['text'],'old readable text');self.assertEqual(restored['content'],[])

 def test_attachment_preview_survives_draft_reload_and_send(self):
  self.start()
  settings=custom(self.rpc('snapshot')['settings'])
  proof=self.rpc('connect_agent',settings)
  self.rpc('complete_setup',{**settings,'name':'小满','connection':proof})
  folder=self.home/'attachments'/'group';folder.mkdir(parents=True)
  path=folder/'input.gif';path.write_bytes(b'GIF89a')
  text='read attachment\n- `'+str(path)+'`'
  preview=self.rpc('attachment_preview',{'text':text})
  self.assertEqual(preview['files'][0]['kind'],'image')
  self.rpc('chat',{'id':'attached','text':text})
  stored=next(m for m in self.rpc('snapshot')['messages'] if m['id']=='attached')
  self.assertEqual(json.loads(stored['content'][0]['data']),preview)
  self.assertEqual(stored['text'],'read attachment')
  self.stop();self.start()
  self.assertEqual(self.rpc('attachment_preview',{'text':text}),preview)

 def test_image_first_and_private_caption_survive_restart(self):
  self.start()
  settings=custom(self.rpc('snapshot')['settings'])
  proof=self.rpc('connect_agent',settings)
  self.rpc('complete_setup',{**settings,'name':'小满','connection':proof})
  folder=self.home/'attachments'/'group';folder.mkdir(parents=True)
  path=folder/'0-image.png';path.write_bytes(b'\x89PNG\r\n\x1a\n')
  second=folder/'1-other`name.png';second.write_bytes(path.read_bytes())
  image=f'- `{path}`'
  cases=[
   ('only',image,'',[path]),
   ('inline',image+'看看 `图标`','看看 `图标`',[path]),
   ('newline',image+'\n看看','看看',[path]),
   ('both',f'{image}\n- `{second}`比较一下','比较一下',[path,second]),
   ('ordinary','- `/tmp/example.png`说明','- `/tmp/example.png`说明',[]),
  ]
  for mid,raw,caption,paths in cases:
   self.rpc('chat',{'id':mid,'text':raw})
  def verify():
   snapshot=self.rpc('snapshot')
   hits=self.rpc('workspace_search',{'query':'/attachments/'})
   self.assertFalse([hit for hit in hits if hit['kind'] in ('agent','message')])
   messages={m['id']:m for m in snapshot['messages']}
   for mid,raw,caption,paths in cases:
    m=messages[mid]
    self.assertEqual(m['text'],caption)
    self.assertEqual([f['path'] for c in m['content'] for f in json.loads(c['data'])['files']],list(map(str,paths)))
  verify()
  self.stop()
  with sqlite3.connect(self.home/'jelli.sqlite') as db:
   state=json.loads(db.execute('select body from agents_workspace').fetchone()[0])
   for member in state['members'].values():
    for m in member['messages']:
     if m['id']=='inline':
      m.update(text=cases[1][1],content=[])
     if m['id']=='both':
      group=json.loads(m['content'][0]['data'])
      group['files'].pop()
      m['content'][0]['data']=json.dumps(group)
      m['text']=cases[3][1]
   write_legacy_workspace(db, state)
  self.start()
  verify()

 def test_attachment_list_and_read_preserve_types_without_picker_text(self):
  self.start()
  settings=custom(self.rpc('snapshot')['settings'])
  proof=self.rpc('connect_agent',settings)
  self.rpc('complete_setup',{**settings,'name':'小满','connection':proof})
  folder=self.home/'attachments'/'batch';folder.mkdir(parents=True)
  types={'pdf':'application/pdf','DOCX':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         'doc':'application/msword','mp4':'video/mp4','wav':'audio/wav'}
  paths=[folder/f'{i}-sample.{ext}' for i,ext in enumerate(types)]
  for path in paths: path.write_bytes(b'fixture')
  self.rpc('chat',{'id':'batch','text':'查看文件\n'+'\n'.join(f'- `{p}`' for p in paths)})
  for attempt in range(2):
   if attempt: self.stop();self.start()
   items=self.rpc('attachment_list')['attachments']
   self.assertEqual(len(items),len(types))
   for item in items:
    self.assertEqual(item['message_preview'],'查看文件')
    mime=types[item['name'].split('.')[-1]]
    self.assertEqual(item['mime_type'],mime)
    read=self.rpc('attachment_read',{'attachment_id':item['id']})
    self.assertTrue(read['exists'])
    self.assertIn(read['path'],list(map(str,paths)))
    self.assertEqual(read['mime_type'],mime)

 def presentation_codex(self):
  fake=self.home/'fake-codex'
  fake.write_text(r'''#!/usr/bin/env python3
import json, pathlib, sys
root=pathlib.Path.cwd()
def emit(v): print(json.dumps(v),flush=True)
for line in sys.stdin:
 v=json.loads(line)
 with (root/'requests.jsonl').open('a') as f: f.write(json.dumps(v)+'\n')
 method=v.get('method')
 if method=='initialize': emit({'id':v['id'],'result':{}})
 elif method=='account/read': emit({'id':v['id'],'result':{'requiresOpenaiAuth':False}})
 elif method in ('thread/start','thread/resume'):
  if method=='thread/start': assert {'present_files','present_pull_request'} <= {t['name'] for t in v['params']['dynamicTools']}
  emit({'id':v['id'],'result':{'sandbox':{'type':'readOnly'},'approvalsReviewer':'user','approvalPolicy':'on-request','thread':{'id':'native-thread'}}})
 elif method=='turn/start':
  emit({'id':v['id'],'result':{'turn':{'id':'turn'}}})
  emit({'id':'media-call','method':'item/tool/call','params':{'tool':'present_files','arguments':{'files':[{'path':'item.txt'}],'caption':'CODEX_TRANSPORT'}}})
 elif v.get('id')=='media-call':
  assert v['result']['success'],v
  emit({'method':'item/completed','params':{'item':{'type':'agentMessage','text':'displayed'}}})
  emit({'method':'turn/completed','params':{'turn':{'status':'completed'}}})
''')
  fake.chmod(0o700)
  return fake

 def test_library_delegation_and_legacy_attachment(self):
  self.start()
  snapshot = self.rpc('snapshot')
  owner = snapshot['main_agent_id']
  fake = self.presentation_codex()
  settings = {**custom(snapshot['settings']), 'workspace':str(self.home), 'codex_path':str(fake)}
  proof = self.rpc('connect_agent', settings)
  self.rpc('complete_setup', {**settings, 'name':'Requester', 'connection':proof})
  worker = self.rpc('agent_create', {'name':'Worker', 'kernel':'codex'})['id']
  other = self.rpc('agent_create', {'name':'Other', 'kernel':'codex'})['id']
  source = self.home/'item.txt'
  source.write_text('ownership')
  def worker_files():
   return [m for m in self.rpc('snapshot', {'agentId':worker})['messages'] if m['content']]
  self.rpc('chat', {'agentId':worker, 'id':'private-turn', 'text':'present privately'})
  self.wait(lambda: len(worker_files()) == 1)
  self.wait(lambda: self.rpc('snapshot', {'agentId':worker})['main_status']=='idle')
  private = worker_files()[0]['id']
  self.assertRegex(private, r'^presentation:[^:]+:private-turn$')
  tid = self.rpc('task_start', {'target_id':worker, 'title':'Deliver', 'goal':'Show the file'})['id']
  self.wait(lambda: len(worker_files()) == 2)
  shared = worker_files()[1]['id']
  source.unlink()
  def check_delivery():
   incoming = self.rpc('snapshot')['received_files']
   self.assertEqual([m['id'] for m in incoming], [shared])
   self.assertEqual(incoming[0]['related_task_id'], tid)
   self.assertEqual(incoming[0]['related_agent_id'], worker)
   self.assertEqual(incoming[0]['content'][0]['agent_id'], worker)
   indexed = self.rpc('attachment_list', {'task_id':tid})['attachments']
   self.assertEqual([(f['message_id'], f['agent_id']) for f in indexed], [(shared, worker)])
   main = self.rpc('snapshot', {'agentId':worker})['messages']
   self.assertEqual([m['id'] for m in main if m['related_task_id']==tid], [shared])
   self.assertNotIn('Show the file', json.dumps(main))
   self.assertEqual(self.rpc('snapshot', {'agentId':other})['received_files'], [])
   worker_files = [m['id'] for m in self.rpc('snapshot', {'agentId':worker})['messages'] if m['content']]
   self.assertEqual(worker_files, [private, shared])
  check_delivery()
  self.stop()
  picked = self.home/'attachments'/'old-picker'/'0-old.md'
  picked.parent.mkdir(parents=True)
  picked.write_text('old file')
  def legacy(ident, text):
   return dict(id=ident, role='user', text=text, at='100', status='sent', reply_to='')
  with sqlite3.connect(self.home/'jelli.sqlite') as db:
   data = json.loads(db.execute('select body from agents_workspace').fetchone()[0])
   data['members'][owner]['messages'] += [
    legacy('legacy-file', '请让执行助手读取这些附件：\n- `'+str(picked)+'`'),
    legacy('just-text', '请让执行助手读取这些附件：\n- `/tmp/no-source-copy`'),
   ]
   # The old record's containing conversation supplies the missing owner.
   del next(m for m in data['members'][worker]['messages'] if m['id']==shared)['content'][0]['agent_id']
   del next(m for m in data['members'][tid]['messages'] if m['id']==shared)['content'][0]['agent_id']
   write_legacy_workspace(db, data)
  self.start()
  def restored():
   check_delivery()
   messages = {m['id']:m for m in self.rpc('snapshot')['messages']}
   self.assertEqual(messages['just-text']['content'], [])
   content, = messages['legacy-file']['content']
   self.assertEqual(content['agent_id'], owner)
   file, = json.loads(content['data'])['files']
   self.assertEqual((file['name'], file['path']), ('old.md', str(picked)))
   return content
  baseline = restored()
  self.stop()
  picked.unlink()
  self.start()
  self.assertEqual(restored(), baseline)

 def test_codex_transport_registers_calls_and_refreshes_tools(self):
  import uuid
  fake=self.presentation_codex()
  (self.home/'item.txt').write_text('transport evidence')
  self.start()
  state=self.rpc('snapshot');settings=state['settings']
  settings.update(kernel='codex',codex_path=str(fake),workspace=str(self.home))
  proof=self.rpc('connect_agent',settings)
  self.rpc('complete_setup',{**settings,'name':'小满','connection':proof})
  for index in range(3):
   if index==2:
    binding=next((self.home/'agents').glob('*/codex-*.json'))
    saved=json.loads(binding.read_text());saved['tool_schema']='old schema';binding.write_text(json.dumps(saved))
   self.rpc('chat',{'id':str(uuid.uuid4()),'text':'present item'})
   self.wait(lambda: len([m for m in self.rpc('snapshot')['messages'] if m.get('content')])==index+1,timeout=10)
   self.wait(lambda:self.rpc('snapshot')['main_status']=='idle',timeout=10)
  calls=[json.loads(line) for line in (self.home/'requests.jsonl').read_text().splitlines()]
  self.assertEqual([c['method'] for c in calls if c.get('method') in ('thread/start','thread/resume')],['thread/start','thread/resume','thread/start'])

if __name__=='__main__':
 import unittest
 unittest.main()
