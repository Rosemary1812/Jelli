import { expect, open, test } from "nsh/test";

// python3 tests/ui_fixture.py --long-thread
// macOS scrolls through each gesture one display frame at a time.
test("long threads open at the newest reply and mount the root on demand", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 680, height: 780, reducedMotion: true });
  await app.waitFor("id:reply-followup-199");
  await app.press("id:reply-followup-199");
  await app.waitFor("id:reply-messages >> id:message-followup-199");
  expect(app.shows("id:reply-messages >> id:message-assistant-17")).toBe(false);
  await app.clear("id:reply-input");
  await app.type("id:reply-input", "继续");
  await app.wait(350);
  expect(app.shows("id:reply-messages >> id:message-followup-199")).toBe(true);
  for (let i = 0; i < 5 && !app.shows("id:reply-messages >> id:message-assistant-17"); i++) {
    await app.scroll("id:reply-messages", -9000);
    await app.wait(250);
  }
  await app.waitFor("id:reply-messages >> id:message-assistant-17");
  await app.press("返回主对话");
  await app.waitUntil(() => !app.shows("id:reply-panel"));
}, 150000);

test("paging twice reaches the beginning and keeps replies accessible", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 680, height: 780, reducedMotion: true });
  await app.waitFor("id:message-followup-199");
  expect(app.shows("id:message-user-0")).toBe(false);
  for (let i = 0; i < 5 && !app.shows("id:message-user-0"); i++) {
    await app.scroll("id:messages", -9000);
    await app.wait(250);
  }
  await app.waitFor("id:message-user-0");
  for (let i = 0; i < 5 && !app.shows("id:message-followup-199"); i++) {
    await app.scroll("id:messages", 9000);
    await app.wait(250);
  }
  await app.waitFor("id:message-followup-199");
}, 150000);
