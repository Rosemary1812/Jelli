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
