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

test("search reveals a task card or message older than the loaded page", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:message-followup-199");
  expect(app.shows("id:task-card-task-6")).toBe(false);
  for (const [query, hit, target] of [
    ["整理项目进展 7", "search-task-task-6", "task-card-task-6"],
    ["第 1 件事", "search-message-user-0", "message-user-0"],
  ] as const) {
    await app.keyboard.press("mod+k");
    await app.waitFor("id:agent-search-input");
    await app.clear("id:agent-search-input");
    await app.type("id:agent-search-input", query);
    await app.waitFor("id:" + hit);
    await app.press("id:" + hit);
    await app.waitFor("id:agent-search", { state: "gone" });
    await app.waitFor("id:messages >> id:" + target);
    expect(app.shows("id:task-panel")).toBe(false);
  }
}, 60000);

test("activity opens the task beside its older chat card and returns to the newest messages", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:message-followup-199");
  expect(app.shows("id:task-card-task-6")).toBe(false);
  await app.press("id:avatar");
  await app.waitFor("id:activity-task-task-6");
  await app.press("id:activity-task-task-6");
  await app.waitFor("id:task-detail >> 整理项目进展 7");
  await app.waitFor("id:messages >> id:task-card-task-6");
  expect(app.shows("id:task-detail >> 未找到原聊天记录。")).toBe(false);
  await app.press("id:task-detail-close");
  await app.waitFor("id:activity-task-task-6");
  await app.press("关闭助手面板");
  await app.waitFor("id:message-followup-199");
}, 60000);
