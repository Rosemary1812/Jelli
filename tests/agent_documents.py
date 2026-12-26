"""Exercise migration, compatibility clients, revisions and forgetting through the real daemon."""
from contextlib import closing, contextmanager
from legacy_workspace import write_legacy_workspace
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile

from agent_workspace import DAEMON, until


@contextmanager
def running(root):
    env = {**os.environ, 'JELLI_HOME': str(root)}
    (root/'endpoint.json').unlink(missing_ok=True)
    proc = subprocess.Popen([DAEMON], env=env)
    try:
        until(lambda: (root/'endpoint.json').exists(), 'isolated daemon startup', 10)

        def rpc(method, **fields):
            result = subprocess.run([DAEMON, 'rpc', method, json.dumps(fields)], env=env,
                                    capture_output=True, text=True)
            if result.returncode:
                raise ValueError(result.stderr)
            return json.loads(result.stdout)
        yield rpc
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def rejected(rpc, method, contains, **fields):
    try:
        rpc(method, **fields)
    except ValueError as error:
        assert contains in str(error), str(error)
    else:
        raise AssertionError(f'{method} unexpectedly succeeded')


def test(root):
    with running(root) as rpc:
        owner = rpc('snapshot')['main_agent_id']
    old_memory = 'fixture tea preference'
    old_duty = '只做摄影，不处理编程'
    with closing(sqlite3.connect(root/'jelli.sqlite')) as db:
        state = json.loads(db.execute('SELECT body FROM agents_workspace').fetchone()[0])
        member = state['members'][owner]
        member['settings'].update(name='摄影助手', duty=old_duty, kernel='pi')
        member['memories'] = [{'id':'imported-id', 'text':old_memory, 'source':'archived source'}]
        write_legacy_workspace(db, state)
    directory = root/'agents'/owner
    directory.mkdir(parents=True,exist_ok=True)
    profile = directory/'PROFILE.md'
    # Simulate upgrading from the earlier PR build with a hand-edited, existing profile.
    profile.write_text('# My profile\n<!-- tidepool-name:start -->\n摄影助手\n<!-- tidepool-name:end -->\ncustom prose\n')
    with running(root) as rpc:
        docs = rpc('context')['agent_documents']
        assert old_duty not in docs['profile'] and 'custom prose' in docs['profile']
        settings = rpc('snapshot')['settings']
        rpc('settings', **{**settings,'name':'程序助手'})
        renamed = rpc('context')
        assert renamed['name'] == '程序助手' and '程序助手' in renamed['agent_documents']['profile']
        assert old_duty not in json.dumps(renamed, ensure_ascii=False)
        assert 'custom prose' in renamed['agent_documents']['profile']
        initial = rpc('memory_read')
        assert old_memory in initial['content']
        assert rpc('snapshot')['memories'] == rpc('memory_list')
        assert rpc('memory_list')[0]['id'] == 'imported-id'
        rejected(rpc,'memory_delete','memory_update',id='imported-id')
        rejected(rpc,'memory_save','memory_update',text='new',source='new')
        rejected(rpc,'memory_update','revision',expected=initial['content'],content='changed')
        empty = '# 记忆\n'
        rpc('memory_update',revision=initial['revision'],content=empty)
        assert rpc('snapshot')['memories'] == rpc('memory_list') == []
        assert rpc('memory_read')['content'] == empty
        # The displaced inode lives for one write to protect delayed editor saves.
        previous, = directory.glob('.MEMORY.md.previous-*')
        assert old_memory in previous.read_text()
        other = rpc('agent_create',name='Other')['id']
        assert old_memory not in rpc('memory_read',agentId=other)['content']
        before_add = rpc('memory_read')
        add = {'revision':before_add['revision'], 'content':'- new fact\n'}
        rpc('memory_update',**add)
        assert not previous.exists()
        assert rpc('memory_list')[0]['text'] == 'new fact'
        rpc('memory_update',revision=rpc('memory_read')['revision'],content=empty)
        rejected(rpc,'memory_update','memory_read',**add)
        assert rpc('memory_read')['content'] == empty
        editing = rpc('memory_read')
        (directory/'MEMORY.md').write_text('- editor preference')
        rejected(rpc,'memory_update','memory_read',revision=editing['revision'],content='overwritten')
        latest = rpc('memory_read')
        rpc('memory_update',revision=latest['revision'],content=latest['content']+'\n- merged')
        assert [e['text'] for e in rpc('memory_list')] == ['editor preference','merged']
        assert 'merged' not in rpc('context',agentId=other)['agent_documents']['memory']
    with running(root) as rpc:
        rejected(rpc,'memory_update','memory_read',**add)
        assert rpc('memory_read')['content'] == '- editor preference\n- merged'
        assert old_duty not in rpc('context')['agent_documents']['profile']
        (directory/'MEMORY.md').unlink()
        assert rpc('context')['agent_documents']['memory'] == empty
        recovered = rpc('memory_read')
        assert recovered['content'] == empty
        assert rpc('memory_list') == []
        rejected(rpc,'memory_update','memory_read',**add)
        rpc('memory_update', revision=recovered['revision'], content='- fresh')
    with closing(sqlite3.connect(root/'jelli.sqlite')) as db:
        state = json.loads(db.execute('SELECT body FROM agents_workspace').fetchone()[0])
        assert state['members'][owner]['memories'][0]['text'] == old_memory
        assert state['members'][owner]['settings']['duty'] == old_duty


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as folder:
        test(Path(folder))
    print('PASS isolated daemon migration, revision replay, compatibility, reread, restart and Agent isolation')
