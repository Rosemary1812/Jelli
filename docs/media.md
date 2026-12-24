# Media presentations

Agents call `present_files` through the same tool registry used by Pi, Codex dynamic tools and MCP clients such as Claude:

```json
{"files":[{"path":"results/chart.png"},{"path":"results/demo.mp4"}],"caption":"Results"}
```

Paths are local, absolute or relative to the calling Agent's workspace. Each call accepts 1–10 regular files of up to 100 MiB each. Files are copied into the private `JELLI_HOME/presentations/<id>` directory before the message is persisted. A failed group creates no message and removes its partial copies. Remote URLs and directories are rejected. The extension determines the preview type; the operating system still determines which codecs it can play. Unsupported or corrupt media keeps its file card and open/reveal actions.

Images and GIFs appear inline. Clicking an image opens that presentation's gallery, with previous/next and zoom controls. Video and audio start only on user action. File actions open the retained copy or reveal it in Finder. Input attachments retain their existing textual path instructions, gain previews in the composer, and are recorded as structured content when sent. The saved draft restores those previews after restart.

## Persisted format

`Message.content` defaults to `[]`, so existing text-only histories need no migration. Each record contains `id`, `kind`, `version`, `agent_id`, `session` and `data`. The daemon binds Agent/session identity; a tool cannot impersonate another Agent. `data` is JSON serialized as a string for the nsh native object bridge. For `kind=files, version=1` it contains:

```json
{"caption":"Results","files":[{"id":"uuid","name":"chart.png","path":"/private/store/chart.png","kind":"image","size":1234}]}
```

The record is stored in the existing SQLite workspace transaction. Assistant presentations inherit the active turn's reply and delegated-task identity. Tool responses contain `messageId` and `presentationId`. Unknown kinds/versions and malformed payloads display a fallback while retaining message text. [GenUI](genui.md) uses the same record envelope.

Codex registers dynamic tools when starting a native thread. The adapter saves a hash of the schema with its native binding. After a schema update it starts a new native thread with the most recent 24 conversation texts in context; the old transcript remains on disk and all Jelli messages remain visible. This avoids silently resuming an old tool list. Pi and Claude load the shared registry for each process/turn.

## Repeatable verification

From the repository root, with the documented Rust/nsh toolchain installed:

```sh
scripts/dev test
scripts/dev check
python3 tests/presentation.py -v
python3 tests/media_live.py codex
python3 tests/media_live.py claude
```

`media_live.py` uses an isolated home under `.local`, the selected engine's existing login and normal model quota. It asks the real Agent to present a GIF, WAV and text file, deletes the source GIF, restarts the daemon, and checks persisted records and copies. It leaves an `evidence.json` file and logs. It does not modify account configuration.

For native UI checks, start the daemon with an isolated `JELLI_HOME`, run `swift tests/media_fixtures.swift "$JELLI_HOME"`, then present `sample.gif`, `sample.png`, `sample.mp4`, `sample.wav` and `report.txt` through RPC. The latter two files are created by the live test. With that daemon running and the same `JELLI_HOME` exported:

```sh
nsh test app/Media.test.tsx --target macos
nsh test app/MediaNative.test.tsx --target macos
nsh test app/GalleryNative.test.tsx --target macos --headless
```

The UI fixture reads actual persisted presentations through the native bridge; it does not replace the daemon with a mock. `MediaNative` additionally records screenshots and checks local playback progress. The Swift generator creates original GIF/PNG/H.264 fixtures. macOS 27 emits deprecation warnings for its older AVFoundation writer calls, retained for compatibility with older macOS versions.

## Layout

Media fits the available width (up to 560 points), uses two image columns when space permits and one in narrow containers, preserves the whole image within its frame, and gives ordinary files a compact row. Names truncate with a full-name tooltip; type and size have secondary emphasis. GIFs have a badge. Loading and failed images have explicit states; a failed thumbnail cannot open an empty gallery. Draft and sent images open the same dark gallery. Click the backdrop or letterboxing to dismiss; the image and zoom toolbar stay open when pressed. Previous/next controls appear only for multiple images.

## Scope

ACP presets also use the shared tool registry. Stored files follow the workspace lifetime. There is no automatic attachment garbage collection.
