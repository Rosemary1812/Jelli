# Jelli preview architecture

The app keeps Wuu Personal's single conversation, centered identity, avatar task panel, bottom composer, and quote reply dialog. The design reference is Wuu `a8515b245`; the installed Wuu client was also inspected read-only. The avatar reuses Wuu’s default Jelli identity and vendored blobatar geometry, with its motion and accessory drawing adapted to native NSH Canvas. This preview does not import Wuu’s React, Electron, Go runtime, data, or engine code.

The CLI, generated bindings and native host share the NSH checkout at `toolchain/nsh`. See the [setup commands](build.md) for the pinned revision.

## Ownership

- `app/App.tsx` owns presentation, input focus, panels and drafts.
- `app/native` exports typed functions to NSH. Rust generates the TypeScript declarations.
- `jelli-daemon` owns the persistent conversation, pending inputs, tasks, approval requests, and memory. SQLite uses WAL and synchronous FULL. Accepted input is persisted before it reaches an engine.
- `runtime.rs` implements Pi JSONL and Codex app-server JSON-RPC directly. Each execution is identified by an engine session and turn; PIDs are not session identities.
- `extensions/coordinator.mjs` gives only the Pi coordinator dispatch/read/continue/stop/review/memory tools. It does not implement another model loop.

The loopback server uses a random capability token written in the owner's private data directory. The Pi extension receives a different token limited to coordinator tools. Neither token is sent to an LLM. HTTP is local only. The UI requests typed snapshots with a revision counter; streamed content is batched every 250–350 ms. This is a preview snapshot protocol, not an event-log replay protocol.

A completed Codex turn enters review. Its result enters Pi's durable inbox after Pi's current turn settles. Pi explicitly records its review before accepting the task. This is review of the executor's report; it does not imply independent verification. Additional requirements increment the task revision and resume the same native Codex thread. Different agents can run in the same directory or in nested directories. Use separate worktrees to isolate overlapping edits.

An interrupted daemon leaves unfinished tasks as unknown and pending approvals expired. It does not replay ambiguous work. The preview shows the trace for manual reconciliation; automated native-session reconciliation is deferred. Main inputs waiting in the inbox can resume; a recorded send with unknown acceptance is never automatically retried.

## Engine access

Pi 1.5.2 and Codex CLI 0.170.0 are the observed local versions. Pi has no built-in filesystem, shell, discovered extensions, skills or MCP tools in the coordinator profile. Codex starts with workspace-write and on-request approvals, routed to the user. Command/file-change approval requests expose accept-once and decline; unsupported request types return a protocol error without granting permission.

The user chose to reuse the existing ChatGPT login. Jelli's private Pi profile resolves the current Codex access token through a local helper. It does not copy the token or refresh token into the repository or modify Codex authentication. Codex owns refresh. If its token expires, open Codex and reconnect Jelli. Other providers continue to use the regular Pi configuration.

## Preview limits

The initial release targets macOS. Claude, reminders, automation, cloud sync, browser control, voice, and direct image understanding by the coordinator are not yet implemented. Full pixel equivalence, avatar customization, and complete dark/narrow-window coverage are not implied by preserving the layout. The task trace is capped in the UI snapshot; the engine's native session remains the authoritative complete record.

Closing the window hides it and keeps work running. The tray can reopen it. Quitting the client also keeps the daemon running, stated in the tray menu. `rpc shutdown` requests all current turns to stop; `rpc daemon_exit` then closes an idle daemon. A local ad hoc signed `build/Jelli.app` bundles the native development host, static UI bundle, daemon, extension and Codex credential resolver. It was launched and exercised directly. A production installer, automatic startup, notarized distribution, and cross-platform packaging are deferred.

Attachments are copied locally and handed to the execution assistant through their saved paths. The coordinator does not itself inspect images.

## Agent documents

Each Agent owns `agents/<id>/PROFILE.md` and `MEMORY.md` under `JELLI_HOME`. The same documents follow that Agent across projects, sessions and kernels. Jelli manages the Agent’s identity and personal memory. Project conventions stay in the project. The marked name in the profile follows the Agent’s name. The previous standalone duty remains in the original SQLite settings for recovery. It is excluded from active identity, including after a rename. User-authored profile prose stays in place.

Every turn receives the current documents as background. They grant no permission to act. Each document has a 64 KiB input limit. If an external editor or a legacy import produces a larger file, the turn receives a size notice. The original stays on disk and an oversized memory cannot be overwritten through the model tool.

`memory_read` returns the current Markdown and revision. `memory_update` requires that revision. A successful change, an attempted exchange after revision validation, or an observed external file change invalidates stale requests. Content returning to an earlier value does not revalidate an earlier request. A model encountering a conflict can reread and merge within the turn. The old list and snapshot formats show a line-oriented view of the current memory. Old unversioned save/delete requests return an upgrade error.

On macOS and Linux the daemon requires the filesystem’s atomic name-exchange operation. When an editor changes the original between validation and exchange, the daemon checks the actual displaced file, reports the conflict, and preserves both versions in the Agent’s private directory. If the filesystem cannot exchange files the daemon returns an error. I/O or verification failures after an exchange report both paths for recovery. The previous inode is kept until the next write, so a delayed save through an open file descriptor can be recovered as a conflict. An editor holding a displaced descriptor beyond its retirement must reopen the current file. Use the revisioned API for coordinated updates.

Forgetting removes a fact from active long-term memory. SQLite migration records and conversation or native session history can retain earlier text. A private previous version can contain the fact until the next write, and conflict copies remain available for manual recovery. Neither recovery files nor the archived SQLite memory records are added to model memory. A model may still see earlier messages as conversation history. Deleting an initialized document produces a read error and never reimports the archived memories. Back up the Agent directory together with the workspace.
