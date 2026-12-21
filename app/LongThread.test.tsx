import { expect, open, test } from "nsh/test";

// python3 tests/ui_fixture.py --long-thread
test("long threads open at the newest reply and mount the root on demand", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 680, height: 780, reducedMotion: true });
  await app.waitFor("id:reply-followup-199");
  await app.press("id:reply-followup-199");
  await app.waitFor("id:reply-messages >> id:message-followup-199");
  expect(app.shows("id:reply-messages >> id:message-assistant-17")).toBe(false);
  await app.scroll("id:reply-messages", -30000);
  await app.waitFor("id:reply-messages >> id:message-assistant-17");
  await app.press("返回主对话");
  await app.waitUntil(() => !app.shows("id:reply-panel"));
});
