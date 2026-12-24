import { expect, open, test } from "nsh/test";

// Run with tests/ui_fixture.py, then with --long-thread for the virtualized list.
test("blank clicks dismiss replies before and during editing, without discarding the draft", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["en-US"] }, width: 680, height: 780, reducedMotion: true });
  await app.waitUntil(() => app.shows("id:reply-followup-199") || app.shows("id:thread-assistant-17"));
  const long = app.shows("id:reply-followup-199");
  const trigger = long ? "id:reply-followup-199" : "id:thread-assistant-17";
  const row = "id:reply-messages >> id:message-" + (long ? "followup-199" : "quoted-followup");
  const text = row + " >> text:" + (long ? "引用回复 199" : "先看第二项。");
  const openThread = async () => { await app.press(trigger); await app.waitFor(row); };
  const closed = () => app.waitFor("id:reply-panel", { state: "gone" });
  // Both fixture bubbles are short and align to opposite sides. At their row's
  // center, a stationary mouse-down/up hits empty space, not a named button.
  const clickBlank = () => app.drag(row, { x: 0, y: 0 });
  await openThread();
  await clickBlank();
  await closed();
  await openThread();
  await app.clear("id:reply-input");
  await app.type("id:reply-input", "Keep this draft");
  await app.drag(text, { x: 0, y: 0 });
  await app.drag(text, { x: 22, y: 0 });
  expect(app.shows("id:reply-panel")).toBe(true);
  await clickBlank();
  await closed();
  await openThread();
  expect(app.value("id:reply-input")).toBe("Keep this draft");
  const blank = "id:reply-blank-" + (long ? "followup-199" : "quoted-followup");
  const frame = app.layout(blank)!;
  // Stay inside the content gutter, clear of the native scrollbar.
  for (const position of [{ x: 14, y: 15 }, { x: frame.width - 16, y: 15 }, { x: frame.width / 2, y: 3 }]) {
    await app.press(blank, { position });
    try { await closed(); } catch { throw new Error(`Thread still open at row point ${position.x}, ${position.y}`); }
    await openThread();
  }
  if (long) {
    await app.scroll("id:reply-messages", -400);
    expect(app.shows("id:reply-panel")).toBe(true);
  }
  await app.press("Back to chat");
  await closed();
  await openThread();
  await app.press("Close thread");
  await closed();
}, 90000);
