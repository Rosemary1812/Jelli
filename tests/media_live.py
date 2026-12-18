"""Real local agent presentation turn, isolated from user data.
Run after building the daemon: python3 tests/media_live.py codex.
Uses the selected engine's existing login and normal model quota.
"""
import base64, json, os, pathlib, subprocess, sys, time, uuid, wave
ROOT=pathlib.Path(__file__).resolve().parent.parent
kernel=sys.argv[1] if len(sys.argv)>1 else 'codex'
home=ROOT/'.local'/('media-live-'+kernel+'-'+time.strftime('%Y%m%d-%H%M%S'));home.mkdir(parents=True)
source=home/'sample.gif';source.write_bytes(base64.b64decode('R0lGODlhAQABAIAAAAAAAP///yH5BAAAAAAALAAAAAABAAEAAAIBRAA7'))
with wave.open(str(home/'sample.wav'),'wb') as audio:
 audio.setparams((1,2,8000,0,'NONE','not compressed'));audio.writeframes(b'\0\0'*8000)
(home/'report.txt').write_text('Jelli persistent presentation acceptance\n')
env=dict(os.environ,PERSONAL_HOME=str(home),PERSONAL_EXTENSION=str(ROOT/'extensions/coordinator.mjs'))
binary=str(ROOT/'target/debug/personal-daemon');log=(home/'daemon.log').open('a')
def boot():
 (home/'endpoint.json').unlink(missing_ok=True)
 p=subprocess.Popen([binary],env=env,stdout=log,stderr=log)
 for _ in range(100):
  if (home/'endpoint.json').exists(): return p
  time.sleep(.1)
 raise RuntimeError('daemon failed')
def rpc(method,args={}):
 return json.loads(subprocess.check_output([binary,'rpc',method,json.dumps(args)],env=env))
process=boot()
try:
 snapshot=rpc('snapshot');settings=snapshot['settings'];settings.update(kernel=kernel,workspace=str(home))
 proof=rpc('connect_agent',settings)
 rpc('complete_setup',{**settings,'name':'Media test','connection':proof})
 rpc('chat',{'id':str(uuid.uuid4()),'text':'请实际调用 present_files，一次展示工作目录的 sample.gif、sample.wav、report.txt，caption 为 MEDIA_LIVE_OK。只调用一次，然后用一句话结束。'})
 deadline=time.monotonic()+150
 while time.monotonic()<deadline:
  state=rpc('snapshot')
  if state['main_status'] not in ('idle','running','connecting','starting') or (state['main_status']=='idle' and any(m['role']=='assistant' for m in state['messages'])): break
  time.sleep(.5)
 records=[m for m in state['messages'] if m.get('content')]
 assert len(records)==1,(state['main_status'],state['error'],state['messages'])
 files=json.loads(records[0]['content'][0]['data'])['files'];assert len(files)==3
 source.unlink();rpc('daemon_exit');process.wait(timeout=5);process=boot()
 restored=rpc('snapshot');assert records[0] in restored['messages']
 assert all(pathlib.Path(f['path']).is_file() for f in files)
 (home/'evidence.json').write_text(json.dumps({'kernel':kernel,'messages':records,'restored':True},ensure_ascii=False,indent=2))
 print('PASS real agent tool -> daemon -> persisted snapshot -> restart',home,flush=True)
finally:
 process.terminate();process.wait(timeout=5);log.close()
