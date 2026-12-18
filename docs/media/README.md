# Media presentations

Agents call `present_files` through the same tool registry used by Pi, Codex dynamic tools and MCP clients such as Claude:

```json
{"files":[{"path":"results/chart.png"},{"path":"results/demo.mp4"}],"caption":"Results"}
```

Paths are local, absolute or relative to the calling Agent's workspace. Each call accepts 1–10 regular files of up to 100 MiB each. Files are copied into the private `PERSONAL_HOME/presentations/<id>` directory before the message is persisted. A failed group creates no message and removes its partial copies. Remote URLs and directories are rejected. The extension determines the preview type; the operating system still determines which codecs it can play. Unsupported or corrupt media keeps its file card and open/reveal actions.

Images and GIFs appear inline. Clicking an image opens that presentation's gallery, with previous/next and zoom controls. Video and audio start only on user action. File actions open the retained copy or reveal it in Finder. Input attachments retain their existing textual path instructions, gain previews in the composer, and are recorded as structured content when sent. The saved draft restores those previews after restart.

## Persisted format

`Message.content` defaults to `[]`, so existing text-only histories need no migration. Each record contains `id`, `kind`, `version`, `agent_id`, `session` and `data`. The daemon binds Agent/session identity; a tool cannot impersonate another Agent. `data` is JSON serialized as a string for the nsh native object bridge. For `kind=files, version=1` it contains:

```json
{"caption":"Results","files":[{"id":"uuid","name":"chart.png","path":"/private/store/chart.png","kind":"image","size":1234}]}
```

The record is stored in the existing SQLite workspace transaction. Assistant presentations inherit the active turn's reply and delegated-task identity. Tool responses contain `messageId` and `presentationId`. Unknown kinds/versions and malformed payloads display a fallback while retaining message text. GenUI is implemented separately in PR #5 using the same record envelope.

Codex registers dynamic tools when starting a native thread. The adapter saves a hash of the schema with its native binding. After a schema update it starts a new native thread with the most recent 24 conversation texts in context; the old transcript remains on disk and all Jelli messages remain visible. This avoids silently resuming an old tool list. Pi and Claude load the shared registry for each process/turn.

## Repeatable verification

From the repository root, with the documented Rust/nsh toolchain installed:

```sh
scripts/personal test
scripts/personal check
python3 tests/presentation.py -v
python3 tests/media_live.py codex
python3 tests/media_live.py claude
```

`media_live.py` uses an isolated home under `.local`, the selected engine's existing login and normal model quota. It asks the real Agent to present a GIF, WAV and text file, deletes the source GIF, restarts the daemon, and checks persisted records and copies. It leaves an `evidence.json` file and logs. It does not modify account configuration.

For native UI checks, start the daemon with an isolated `PERSONAL_HOME`, run `swift tests/media_fixtures.swift "$PERSONAL_HOME"`, then present `sample.gif`, `sample.png`, `sample.mp4`, `sample.wav` and `report.txt` through RPC. The latter two files are created by the live test. With that daemon running and the same `PERSONAL_HOME` exported:

```sh
nsh test app/Media.test.tsx --target macos
nsh test app/MediaNative.test.tsx --target macos
```

The UI fixture reads actual persisted presentations through the native bridge; it does not replace the daemon with a mock. `MediaNative` additionally records screenshots and checks local playback progress. The Swift generator creates original GIF/PNG/H.264 fixtures. macOS 27 emits deprecation warnings for its older AVFoundation writer calls, retained for compatibility with older macOS versions.

## Recorded validation

On 2026-12-07, real Wuu, Codex and Claude turns each invoked `present_files`, persisted three files, and passed deletion/restart recovery. Pi's live attempt reached its configured provider and failed with HTTP 402 `insufficient_balance`; no account settings were changed. The deterministic daemon suite passed four cases including old text restoration, invalid/FIFO files, attachment persistence and Codex schema refresh across start/resume/start.

The final native type check and macOS app bundle build passed. Two macOS tests passed for data parsing and gallery opening/zoom/switch/dismissal; another passed against the real daemon for timeline loading, H.264 progress and WAV playback/end events. Direct desktop inspection confirmed the actual cards and animated GIF gallery; it found and verified a fix for gallery placement and control spacing. nsh's screenshot export returned blank images, so those files are not included as evidence. The desktop screenshots in the development chat show the actual rendering. No claim is made about all codecs, other OS versions or physical speaker output.

## Media layout review (2026-12-07)

A nonsensitive sample was generated in the installed Devin Cloud client: PNG, two-frame GIF and a 107-byte text file. The observed conversation embedded the two images and showed the text file as a compact name/size row with preview/download actions. This informed the hierarchy here; no branding or code was copied. The later detailed screenshot/interaction pass was interrupted by the Mac lock screen.

The previous Jelli layout gave each file a tall card and used fixed-width image frames. Media now fits the available width (up to 560 points), uses two image columns when space permits and one in narrow containers, preserves the whole image within its frame, and gives ordinary files a compact row. Names truncate with a full-name tooltip; type and size have secondary emphasis. GIFs have a badge. Loading and failed images have explicit states; a failed thumbnail cannot open an empty gallery. The gallery displays position/zoom and keeps controls inside the window.

`nsh test app/MediaLayout.test.tsx --target macos` passed two cases using real retained media: 360-point light/dark windows, missing-image errors, disabled failed thumbnails, gallery errors/dismissal, and resizing to 900 points. The native video/audio and gallery test also passed after the layout change, and `scripts/personal check` passed. These are interaction/style-value checks, not pixel-perfect visual proof. The new `MediaLayoutPreview.tsx` includes a long Chinese filename and missing image for a repeatable desktop review. Final direct inspection of the revised layout, including aspect ratios and tooltip clipping, is pending manual unlock; no after screenshot is claimed yet.

## Scope

ACP presets also use the shared tool registry. Live ACP media presentation was not exercised in the recorded validation. No pipi code was copied; its presentation behavior was used as a reference. Stored files currently follow the workspace lifetime; automatic attachment garbage collection is not included.
