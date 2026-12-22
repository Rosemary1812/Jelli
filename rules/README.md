# Workspace rules

The daemon invokes `review.mjs` to check a worker report against its task, turn and requirements revision. The legacy `memory.mjs` rule describes the provenance of archived SQLite records. Current memory updates use the revisioned Markdown document. The packaged app loads these files from its Resources/rules directory.

The underlying `archived-records.mjs` and `controller-review.mjs` were extracted from the Personal plugin at [Wuu revision 1bb7c71](https://github.com/blueberrycongee/wuu/tree/1bb7c71c4a24c40820fea0d78667941f269e68af/plugins/personal/src). The [MIT license](LICENSE) applies to those sources.

Run `node --test rules/tests/records-review.mjs` from the repository root.
