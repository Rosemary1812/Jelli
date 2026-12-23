#!/usr/bin/env python3
"""Start an isolated, real daemon with a long conversation for UI checks."""
from legacy_workspace import write_legacy_workspace
import json, os, pathlib, sqlite3, subprocess, sys, time, uuid
ROOT = pathlib.Path(__file__).resolve().parent.parent
home = ROOT / '.local' / ('ui-polish-' + time.strftime('%Y%m%d-%H%M%S'))
home.mkdir(parents=True)
workspace = home / 'workspace'
workspace.mkdir()
env = dict(os.environ, JELLI_HOME=str(home), JELLI_EXTENSION=str(ROOT/'extensions/coordinator.mjs'))

messages = []
for i in range(18):
    messages.extend([
        dict(id=f'user-{i}', role='user', text=f'第 {i+1} 件事：帮我整理今天的项目进展。', reply_to='', status='sent', at='2026-11-29T10:00:00Z'),
        dict(id=f'assistant-{i}', role='assistant', text=f'第 {i+1} 项已经整理好了。\n\n- 保留主聊天的阅读位置。\n- 在引用回复里继续讨论。\n- 在聊天中查看任务状态。', reply_to='', status='sent', at='2026-11-29T10:00:01Z')])
tasks = [dict(id=f'task-{i}', title=f'整理项目进展 {i+1}', goal='整理项目进展，并给出下一步建议。', cwd=str(workspace), status='completed', session='', turn='', revision=1, result='## 本次结果\n\n完成了项目检查。\n\n| 检查 | 结果 |\n| --- | --- |\n| 构建 | 通过 |\n| 中文输入 | 待实测 |', trace='UI_FIXTURE_TRACE: this is fixture output, not an engine execution.', review='这是用于测试界面排版的示例事项。', error='') for i in range(7)]
# Generate the workspace with the same daemon used by the UI.
binary = str(ROOT/'target/debug/jelli-daemon')
log = open(home/'daemon.log', 'w')
def boot():
    (home/'endpoint.json').unlink(missing_ok=True)
    proc = subprocess.Popen([binary], env=env, stdout=log, stderr=log, start_new_session=True)
    for _ in range(100):
        if (home/'endpoint.json').is_file(): return proc
        if proc.poll() is not None: raise RuntimeError('Fixture daemon exited')
        time.sleep(.1)
    raise RuntimeError('Fixture daemon failed to start')
def rpc(method, args):
    return json.loads(subprocess.check_output([binary,'rpc',method,json.dumps(args)],env=env))
proc = boot()
main = rpc('snapshot',{})['main_agent_id']
worker = str(uuid.uuid4())
rpc('daemon_exit',{})
proc.wait(timeout=10)
with sqlite3.connect(home/'jelli.sqlite') as db:
    data = json.loads(db.execute('select body from agents_workspace where id=1').fetchone()[0])
    member = data['members'][main]
    messages[-1].update(related_agent_id=worker, related_task_id='task-6')
    messages.append(dict(id='quoted-followup', role='user', text='先看第二项。', reply_to='assistant-17', status='sent', at='2026-11-29T10:01:00Z'))
    if "--long-thread" in sys.argv:
        messages.extend(dict(id=f'followup-{i}', role='assistant', text=f'引用回复 {i}', reply_to='assistant-17',
                             status='sent', at='2026-11-29T10:02:00Z') for i in range(200))
    # Seed the two ready assistants directly, keeping this UI fixture independent of installed CLIs.
    member['settings'].update(name='小满', kernel='codex')
    worker_member = json.loads(json.dumps(member))
    worker_member.update(id=worker, session=str(uuid.uuid4()))
    worker_member['settings'].update(name='阿青', duty='负责相册体验')
    data['members'][worker] = worker_member
    member['messages'] = messages
    member['settings']['workspace'] = str(workspace)
    for task in tasks:
        task.update(requester_id=main, assignee_id=worker, parent_id='')
    data['tasks'] = tasks
    if "--exchange" in sys.argv or "--long-exchange" in sys.argv:
        worker_member["mascot"] = "moon"
        data['tasks'] = []
        def msg(i,role,text,**kw):
            return dict(id='msg-'+str(i), role=role,text=text,reply_to='',status='sent',at=f'2026-12-19T06:{i:02d}:00Z',**kw)
        worker_member['messages']=[msg(1,'user','帮我安排周六的摄影展。'),msg(2,'assistant','好，我找小满确认一下开馆时间。'),msg(9,'assistant','已经确认，周六上午十点开馆。')]
        answer = '可以。周六十点开馆，逛完刚好去吃午饭。'
        if "--long-exchange" in sys.argv:
            answer = '\n\n'.join(f'第 {i} 站：参观摄影展，随后前往下一展厅。' for i in range(1, 41)) + '\n\n行程结束。'
        member['messages']=[
            msg(3,'user','查一下摄影展的开放时间，顺便告诉阿青。'),
            msg(4,'assistant','好，我来核对周末的安排。'),
            msg(5,'agent','周六上午能入场吗？想把摄影展排在午饭前。',agent_prose=True,related_agent_id=worker,exchange_from=worker,exchange_to=main),
            msg(6,'assistant',answer,exchange_from=main,exchange_to=worker),
            msg(7,'assistant','周六开放时间是 10:00 到 18:00。我已经告诉阿青了。'),
            msg(10,'user','好，帮我留出两个小时。'),
            msg(11,'assistant','已留出周六上午十点到十二点。')]
    write_legacy_workspace(db, data)
proc = boot()
(home/'test-daemon.pid').write_text(str(proc.pid))
(ROOT/'.local/ui-fixture-path').write_text(str(home))
print(home)
