---
name: verify-tidepool
description: Verify Tidepool's macOS desktop app through its real user interface, with evidence of actions and results. Use when checking a Tidepool feature or regression.
---

# Verify Tidepool

Read [the feature map](features/README.md) and the relevant feature file. Test the checkout that contains the change; record `git rev-parse HEAD`. Tidepool is an NSH native macOS app with a Rust daemon. UI results do not prove an engine request or persistence unless those effects are also checked.

## Launch

Use macOS with the pinned NSH checkout described in the repository README at `toolchain/nsh`, Rust, Node, Python, and a working `NSH_BIN`. For the user's main installed-app data, set `PERSONAL_HOME="$HOME/Library/Application Support/PersonalNSH"` explicitly: `scripts/personal` otherwise defaults to this worktree's `.local/workspace-data`. Select the data directory requested for the task; it may contain real chats and settings.

From the repository root, run `PERSONAL_HOME="$HOME/Library/Application Support/PersonalNSH" NSH_BIN="$PWD/toolchain/nsh/target/debug/nsh" ./scripts/personal run`. The NSH binary and `toolchain/nsh` sources must come from the same checkout; a symlink to a different source checkout caused a Cargo package collision in a fresh worktree. Build or provision that checkout's CLI first. Keep the process/session ID and its output. Wait for the native window and the current assistant or setup screen. The native module may connect to an existing daemon for that data directory. Do not assume that daemon uses this checkout: inspect the process executable and report a mismatch. Do not stop, replace, or concurrently drive another user's running instance to force a match. A client using a different existing daemon can still provide UI evidence, but record the mismatch and do not claim that the checkout's daemon was tested.

## Doctor

Check `git rev-parse HEAD`, the launch output, the Tidepool window's accessibility tree, and the daemon's executable path with `ps -axo pid=,command= | rg '[p]ersonal-daemon'`. The native window must show the expected screen. Check both client and daemon versions; if either differs from the checkout, report which components were tested and do not make claims about the untested components. A migration notice or absent engine connection is a precondition failure for chat tests, not a passing chat test.

## Drive

Use the available native computer-use tool to select the Tidepool app, inspect its accessibility tree, and click controls by their current accessible names or IDs. After each action inspect the new tree. Fall back to screenshots and coordinates only when necessary, recording that choice. Test the user-visible path, not an internal RPC or test-only state setter. Use [features](features/README.md) for exact entry points and expected results. Real engine calls can incur cost and write messages or files; use them only as needed for the requested verification. Do not delete or rewrite existing user data during cleanup.

## Automated macOS smoke test

With an existing assistant and the pinned NSH CLI, run `.agents/skills/verify-tidepool/scripts/smoke-macos`. It uses the selected `PERSONAL_HOME` (the installed-app directory by default), starts a real native test client, and checks the activity and library tabs, sidebar, and empty search. It does not send a message or change settings. It may reuse a pre-existing daemon. Set `NSH_BIN` to the CLI from the matching `toolchain/nsh` checkout; if `cargo` is not on PATH, set `PERSONAL_CARGO_HOME` and `PERSONAL_RUSTUP_HOME`. Record the daemon executable before running and do not run concurrent tests against the same data. The test writes `live-*.png` in `.local/verification-evidence/` and overwrites these names on the next run; move them and the test output into a run-specific directory. Inspect screenshots: macOS NSH captures have produced blank white images despite passing semantic checks. Treat a blank capture as missing visual proof and use native computer-use screenshots and accessibility state where possible.

## Evidence

Save evidence outside the data directory, for example `.local/verification-evidence/<run-id>/` in the checkout. Capture the pre-action state and resulting state, including screenshots or accessibility output, the tested commit, data directory, action, outcome, and any relevant side effects. Keep private chats, credentials, tokens, and user data out of commits and PRs. For persistent changes, verify the saved state independently through the app after reopening or a read-only state inspection; screenshots alone do not prove persistence. Report every skipped feature and precondition. Do not call a mock result a live-engine result.

## Cleanup

Close only the client started for this run; stop only a daemon whose ownership by this run is certain and whose shutdown will not interrupt another client or task. Never kill by process name, stop another user's daemon, delete the main data directory, or delete evidence. Check the evidence remains readable after cleanup. If the run reused a pre-existing app or daemon, leave it running and report that fact.
