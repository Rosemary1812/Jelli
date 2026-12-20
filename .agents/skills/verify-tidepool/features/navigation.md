# Assistant navigation and search

Find and open an assistant from the sidebar without losing the conversation context.

## Sub-features

- Open an existing assistant; collapse and expand the sidebar; search by name, activity or recent message.

## How to get to it (user POV)

Use the sidebar's assistant entry, `收起侧栏` / `展开侧栏`, `搜索工作区`, or Command-K.

## Driving it with native computer use

Preconditions: an assistant exists and the window is wide enough for the sidebar. Inspect the accessibility tree. Click `收起侧栏` and confirm the collapsed control says `展开侧栏`; expand it again. Open `搜索工作区`, enter an existing assistant name, and confirm its matching name and avatar. Close by clicking the backdrop or pressing Escape. Record the before and after states. Exercise Command-K separately if it is in scope.

## Gotchas

Results depend on real local data. Do not enter private search terms into a shared report. A narrow window may hide the sidebar; use `切换 Agent`.
