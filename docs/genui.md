# Agent-generated interactive pages

`present_ui` accepts self-contained HTML/CSS/JavaScript, a short `title`, optional JSON `state`, and optional `ui_id`. It does not prescribe a component vocabulary. The shared tool catalog exposes it to Pi extensions, Codex dynamic tools, Claude MCP, and ACP clients using the workspace MCP server. Restart an existing engine connection to load the new catalog. Only Codex has been exercised with a real model for this change; see PR validation for the remaining engines.

```json
{
  "ui_id": "budget",
  "title": "Travel budget",
  "state": {"quantity": 2},
  "html": "<label>People <input id='n' type='number' value='2'></label><button onclick=\"window.tidepool.submit('calculate',{quantity:Number(document.getElementById('n').value)})\">Calculate</button><script>document.getElementById('n').value=window.tidepool.state.quantity;</script>"
}
```

Local edits never call a model. The page calls `window.tidepool.submit(action, data)` from its own button. Jelli freezes the first candidate, displays its action and JSON, and requires a separate native confirmation. The page cannot press that button or replace the candidate while it is awaiting confirmation. The user can discard it and adjust again. The confirmed operation becomes a quoted user message in the original Agent session. Treat submitted JSON as user data, not as system instructions.

Each page revision accepts one submission. Reusing the returned `ui_id` replaces its content in the same message and advances its revision. The daemon verifies the Agent, session, version, action and payload size. It persists consumption and queues the message in one SQLite state transaction. Retrying the same event ID is idempotent; a different event for a consumed revision, an old revision, a foreign Agent or an expired session is rejected.

The message stores HTML, initial state, and the last confirmed submission as state. This restores the page after restart. Unsaved DOM edits are intentionally ephemeral; use `window.tidepool.state` to initialize controls. Updates must include the desired state. Limits are 256 KiB HTML, 24 KiB JSON state/submission, a 200-byte title, 32 pages and 2 MiB page records per Agent. A title remains readable when the page fails or the platform lacks support.

## Isolation

Rendering is enabled on macOS only. A small macOS native component registered through nsh creates a nonpersistent WKWebView with Apple’s public `WKWebpagePreferences.lockdownModeEnabled` enabled before any HTML loads. It loads a trusted, static outer document; generated markup is assigned exclusively to a sandboxed `srcdoc` iframe with `allow-scripts` and no `allow-same-origin`, navigation, forms, popup or download privileges. HTML is serialized as escaped JSON rather than interpolated into script markup.

The outer CSP denies network connections, media, objects, external styles/scripts, forms and base URLs. It allows inline code/styles and data images/fonts. Its frame policy admits the local srcdoc frame, not remote navigation. The generated page inherits the CSP and cannot relax it. The component’s native navigation delegate permits only `about:blank` and `about:srcdoc` in every frame, and denies new windows and file pickers. `nsh.json` also retains an empty generic WebView host allowlist. No download listener or custom URL scheme is registered. The view has an ephemeral website data store.

The native message handler explicitly rejects non-main-frame messages, and `window.nsh` is injected only into the trusted main frame. Every accepted message must also carry a per-mount random token held by the trusted outer page; generated code cannot read that page across the opaque-origin boundary. The outer page accepts candidates only from its exact iframe window. The host exposes only a bounded submission parser, never a generic native method dispatcher, terminal, filesystem or credentials.

The application itself retains read access beneath the user's home for native media cards and dialogs. This is not delegated to the generated frame; that frame has no origin or bridge capable of reading those paths. `PERSONAL_HOME` outside the home directory needs a corresponding app capability for native media, but does not change the GenUI frame policy.

This is not a resource quota system: hostile or broken JavaScript can consume WebKit resources. Loading/process errors leave the summary available; closing the panel destroys its WebView. Unsupported platforms show the summary instead of running unverified page code.

The generic nsh WebView audit demonstrated that CSP alone still allowed constructing an `RTCPeerConnection`. Lockdown Mode disables this network path at the WebKit level, including fresh child-frame realms; the wrapper additionally refuses to load generated code if it can still construct a connection. It never changes the device-wide Lockdown setting. Systems without the required API fail closed. See [Apple’s per-WebView preference](https://developer.apple.com/documentation/webkit/wkwebpagepreferences/islockdownmodeenabled). Lockdown can restrict WebKit features such as downloadable fonts; the tool promises self-contained basic HTML interactions, not a full browser.

Run `node --experimental-strip-types tests/genui-page.mjs`, `python3 tests/genui.py`, and `NSH_BIN=/path/to/nsh python3 tests/genui-webview.py` with the usual Rust build environment. The last test launches an actual macOS WebView and a reachable HTTP tripwire; any generated-page request fails the test.

## Validation on 2026-12-07

Using nsh source `4a11485` on macOS:

- `scripts/personal check` and `nsh build app/App.tsx` passed. Rust tests: 3 passed; daemon GenUI tests: 3 passed; JavaScript envelope/embedding and fail-closed checks passed.
- The real WKWebView test passed with a reachable local network tripwire receiving zero page requests. Parent-document access, origin storage, HTTP/file fetch and WebRTC were blocked. A subframe's direct native message with the known test token was rejected.
- A real Codex Agent discovered `present_ui`, created a budget page and updated the same UI ID to revision 2. Desktop interactions changed quantity to 9 and produced a native confirmation. Further page changes did not replace the frozen candidate. Confirmation delivered quantity 9, and the same native Codex session replied `GENUI_REPLY quantity=9` under the original page.
- Both daemon and client were restarted. The persisted HTML/state/revision/consumed-event record was identical. Reopening the real page showed quantity 9 and the submitted status; its original quoted reply remained visible.
- The page and confirmation were visually inspected in the native client. Automated screenshot export was unreliable on this desktop setup, so no blank/thumbnail image is supplied as visual evidence.

An earlier live round crossed the parallel foundation's tool-schema migration and therefore changed the native Codex thread. The final round above ran after that migration and explicitly verified an unchanged native thread ID. Pi, Claude, Wuu and other operating systems have not been exercised end-to-end for GenUI in this PR. Unsupported operating systems display the summary. Unconfirmed DOM edits are not persisted.

## Host presentation follow-up

The entry card keeps its title when expanded, uses theme-aware neutral surfaces, and shows a consumed status even when collapsed. The native confirmation explains that its displayed payload is frozen and offers a return-to-edit action. Updating only submission state leaves the current page open; replacing its revision closes the old page. Generated HTML keeps its own styling.

`app/GenUIPreview.tsx` is a synthetic fixture for narrow layouts, long titles, both themes, script failure, consumed state and unsupported versions. `app/GenUIPreview.test.tsx` checks the submission-state transition and revision/fallback behavior in the native host.

For reference, the existing logged-in ChatGPT conversation inspected during this follow-up exposed an image viewer for a generated website screenshot, with a separate host toolbar and close control. It was not an interactive GenUI example, so it does not establish ChatGPT's GenUI behavior. No new chat messages were sent and no private conversation content is included here.

Follow-up automated checks passed: native light/dark state tests (2), real WKWebView isolation test (1, zero tripwire requests), daemon tests (3), JavaScript checks and full app bundle build. The first error-case expectation was corrected to the opaque iframe’s actual `Script error.` report. Final pixel-level review and clear before/after captures are pending: desktop capture first returned a tilted thumbnail, then CUA reported a locked Mac requiring manual unlock. These are not counted as successful screenshot evidence.
