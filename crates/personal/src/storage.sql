-- Read-only export for legacy tooling. An old daemon's INSERT OR REPLACE
-- must fail instead of overwriting data it cannot maintain.
DROP TABLE agents_workspace;
CREATE TABLE workspace_meta(id INTEGER PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE workspace_sequence(id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE workspace_members(id TEXT PRIMARY KEY, body TEXT NOT NULL, activity TEXT NOT NULL, last_active_at TEXT NOT NULL);
CREATE TABLE workspace_messages(member TEXT NOT NULL, position INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(member,position)) WITHOUT ROWID;
CREATE TABLE workspace_tasks(position INTEGER PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE workspace_receipts(id TEXT PRIMARY KEY, body TEXT NOT NULL);

CREATE VIEW agents_workspace(id,body) AS
SELECT meta.id, json_set(meta.body,
    '$.sequence', (SELECT value FROM workspace_sequence WHERE id=1),
    -- json_group_object truncates keys containing NUL. Quote the entire ID.
    '$.receipts', json((SELECT '{'||coalesce(group_concat(json_quote(id)||':'||body),'')||'}'
                       FROM workspace_receipts)),
    '$.tasks', json((SELECT json_group_array(json(body)) FROM (SELECT body FROM workspace_tasks ORDER BY position))),
    '$.members', json((SELECT json_group_object(m.id,json_set(m.body,
        '$.activity',m.activity, '$.last_active_at',m.last_active_at,
        '$.messages',json((SELECT json_group_array(json(body)) FROM
            (SELECT body FROM workspace_messages WHERE member=m.id ORDER BY position)))))
        FROM workspace_members m))
) FROM workspace_meta meta;
