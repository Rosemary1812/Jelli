#!/usr/bin/env python3
"""Start an isolated, real daemon with a long conversation for UI checks."""
import json, os, pathlib, sqlite3, subprocess, time, uuid
ROOT = pathlib.Path(__file__).resolve().parent.parent
home = ROOT / '.local' / ('ui-polish-' + time.strftime('%Y%m%d-%H%M%S'))
home.mkdir(parents=True)
workspace = home / 'workspace'
workspace.mkdir()
env = dict(os.environ, PERSONAL_HOME=str(home), PERSONAL_EXTENSION=str(ROOT/'extensions/coordinator.mjs'))
env['PATH'] = '/Users/lulingxi/.local/share/fnm/node-versions/v22.23.2/installation/bin:' + env['PATH']

messages = []
for i in range(18):
    messages.extend([
        dict(id=f'user-{i}', role='user', text=f'第 {i+1} 件事：帮我整理今天的项目进展。', reply_to='', status='sent', at='2026-11-29T10:00:00Z'),
        dict(id=f'assistant-{i}', role='assistant', text=f'第 {i+1} 项已经整理好了。\n\n- 保留主聊天的阅读位置。\n- 在引用回复里继续讨论。\n- 在事项面板查看执行结果。', reply_to='', status='sent', at='2026-11-29T10:00:01Z')])
tasks = [dict(id=f'task-{i}', title=f'整理项目进展 {i+1}', goal='整理项目进展，并给出下一步建议。', cwd=str(workspace), status='completed', session='', turn='', revision=1, result='## 本次结果\n\n完成了项目检查。\n\n| 检查 | 结果 |\n| --- | --- |\n| 构建 | 通过 |\n| 中文输入 | 待实测 |', trace='UI_FIXTURE_TRACE: this is fixture output, not an engine execution.', review='这是用于测试界面排版的示例事项。', error='') for i in range(7)]
# Generate the workspace with the same daemon used by the UI.
binary = str(ROOT/'target/debug/personal-daemon')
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
with sqlite3.connect(home/'personal.sqlite') as db:
    data = json.loads(db.execute('select body from agents_workspace where id=1').fetchone()[0])
    member = data['members'][main]
    messages[-1].update(related_agent_id=worker, related_task_id='task-6')
    messages.append(dict(id='quoted-followup', role='user', text='先看第二项。', reply_to='assistant-17', status='sent', at='2026-11-29T10:01:00Z'))
    # Seed the two ready assistants directly, keeping this UI fixture independent of installed CLIs.
    member['settings'].update(name='小满', kernel='codex')
    worker_member = json.loads(json.dumps(member))
    worker_member.update(id=worker, session=str(uuid.uuid4()), activity='整理相册')
    worker_member['settings'].update(name='阿青', duty='负责相册体验')
    data['members'][worker] = worker_member
    member['messages'] = messages
    member['settings']['workspace'] = str(workspace)
    for task in tasks:
        task.update(requester_id=main, assignee_id=worker, parent_id='')
    data['tasks'] = tasks
    db.execute('update agents_workspace set body=? where id=1',(json.dumps(data),))
proc = boot()
(home/'test-daemon.pid').write_text(str(proc.pid))
(ROOT/'.local/ui-fixture-path').write_text(str(home))
print(home)
