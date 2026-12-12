# Assistant setup and settings

Connect a local agent, name an assistant, and view its configuration.

## Sub-features

- Initial connection and naming; replacement connection for a migrated assistant; inspect identity and connection settings.

## How to get to it (user POV)

Follow the initial setup screen, `选择新连接` on the migration notice, or the name below the chat avatar to edit an assistant’s identity. Its engine settings open from the engine and model summary in the avatar’s sidebar.

## Driving it with native computer use

Preconditions: a suitable local CLI and account are available for connection tests. Inspect the displayed setup or migration state first. To inspect the engine, click the chat avatar, then click the engine and model below the assistant’s name. Verify the engine dialog shows the current choice. Click `取消` and verify the sidebar still shows the previous summary. Close without saving unless the task explicitly calls for a setting change. For initial setup or migration, follow the actual screen and verify connection and the named assistant after completion.

## Gotchas

Connecting or migrating changes real settings and may start a CLI or incur model usage. Do not change the user's existing connection merely to satisfy a smoke test. A disabled `编辑助手` during migration is not a successful settings test.
