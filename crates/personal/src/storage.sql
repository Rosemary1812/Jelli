-- The view keeps the previous single-document format available for exports
-- and offline imports. Old daemons use INSERT OR REPLACE, which fails on a
-- view instead of overwriting data they cannot maintain.
ALTER TABLE agents_workspace RENAME TO workspace_import;
CREATE TABLE workspace_meta(id INTEGER PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE workspace_sequence(id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE workspace_members(id TEXT PRIMARY KEY, body TEXT NOT NULL, activity TEXT NOT NULL, last_active_at TEXT NOT NULL);
CREATE TABLE workspace_messages(member TEXT NOT NULL, position INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(member,position)) WITHOUT ROWID;
CREATE TABLE workspace_tasks(position INTEGER PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE workspace_receipts(id TEXT PRIMARY KEY, body TEXT NOT NULL);

CREATE VIEW agents_workspace AS
SELECT id,body FROM workspace_import
UNION ALL
SELECT meta.id, json_set(meta.body,
    '$.sequence', (SELECT value FROM workspace_sequence WHERE id=1),
    '$.receipts', json((SELECT json_group_object(id,json(body)) FROM workspace_receipts)),
    '$.tasks', json((SELECT json_group_array(json(body)) FROM (SELECT body FROM workspace_tasks ORDER BY position))),
    '$.members', json((SELECT json_group_object(m.id,json_set(m.body,
        '$.activity',m.activity, '$.last_active_at',m.last_active_at,
        '$.messages',json((SELECT json_group_array(json(body)) FROM
            (SELECT body FROM workspace_messages WHERE member=m.id ORDER BY position)))))
        FROM workspace_members m))
) FROM workspace_meta meta WHERE NOT EXISTS(SELECT 1 FROM workspace_import);

CREATE TRIGGER import_workspace INSTEAD OF UPDATE OF body ON agents_workspace
BEGIN
    INSERT OR REPLACE INTO workspace_import VALUES(1, NEW.body);
END;
