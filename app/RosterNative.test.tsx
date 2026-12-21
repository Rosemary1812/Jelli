import { expect, open, test } from "nsh/test";

// Seed with tests/ui_fixture.py --exchange. Run on macOS with --foreground.
test("an unread reply moves with the roster and stays read after reopening", async () => {
  const options = { platform: "macos" as const, localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true };
  const initial = await open("./App.tsx", options);
  const readKey = () => Object.keys(initial.storage()).find(key => key.startsWith("roster.read.v1."));
  await initial.waitUntil(() => !!readKey());
  const key = readKey()!;
  const baseline = JSON.parse(initial.storage()[key]);
  const worker = Object.keys(baseline).find(id => baseline[id] === "msg-9")!;
  expect(Boolean(worker)).toBe(true);
  baseline[worker] = "msg-2";
  const app = await open("./App.tsx", { ...options, storage: { [key]: JSON.stringify(baseline) } });
  await app.waitFor("id:trailing-unread-" + worker);
  await app.press("收起侧栏");
  await app.waitFor("id:corner-unread-" + worker);
  await app.press("id:agent-阿青");
  await app.waitFor("给阿青发消息");
  await app.waitFor("id:corner-unread-" + worker, { state: "gone" });
  await app.waitUntil(() => JSON.parse(app.storage()[key])[worker] === "msg-9");
  const reopened = await open("./App.tsx", { ...options, storage: app.storage() });
  await reopened.waitFor("id:agent-阿青");
  await reopened.waitUntil(() => JSON.parse(reopened.storage()[key])[worker] === "msg-9");
  expect(reopened.shows("id:trailing-unread-" + worker)).toBe(false);
}, 40000);

test("idle roster eyes wake on row hover and settle on leave", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion });
    await app.waitFor("id:agent-阿青");
    const key = Object.keys(app.storage()).find(key => key.startsWith("roster.read.v1."))!;
    const read = JSON.parse(app.storage()[key]);
    const worker = Object.keys(read).find(id => read[id] === "msg-9")!;
    const canvas = "id:roster-avatar-" + worker + "-idle-";
    await app.waitFor(canvas + "still");
    for (const compact of [false, true]) {
      if (compact) await app.press("收起侧栏");
      await app.hover("id:agent-阿青");
      await app.waitFor(canvas + (reducedMotion ? "still" : "animated"));
      await app.hover("id:composer");
      await app.waitFor(canvas + "still");
    }
    await app.press("id:agent-阿青");
    await app.waitFor("给阿青发消息");
  }
}, 90000);
