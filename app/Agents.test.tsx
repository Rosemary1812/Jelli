import { expect, open, test } from "nsh/test";

test("agents keep their own composer and selected identity", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:agent-小满");
  await app.waitFor("id:agent-阿青");
  await app.clear("id:composer");
  await app.type("id:composer", "小满的待发消息");
  await app.press("id:agent-阿青");
  await app.waitFor("给阿青发消息");
  await app.clear("id:composer");
  await app.type("id:composer", "阿青的待发消息");
  await app.press("id:agent-小满");
  await app.waitFor("给小满发消息");
  expect(app.value("id:composer")).toBe("小满的待发消息");
  await app.press("id:agent-阿青");
  await app.waitFor("给阿青发消息");
  expect(app.value("id:composer")).toBe("阿青的待发消息");
});


test("delegated tasks are status only and leave the library in place", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:task-card-task-6");
  expect(app.shows("id:task-card-task-6 >> 已完成")).toBe(true);
  expect(app.shows("id:task-card-task-6 >> 阿青")).toBe(true);
  expect(app.shows("id:task-card-task-6 >> 整理项目进展 7")).toBe(true);
  expect(app.shows("role:button[/整理项目进展 7/]")).toBe(false);
  expect(app.shows("查看事项")).toBe(false);
  expect(app.shows("id:task-panel")).toBe(false);
  await app.press("id:avatar");
  await app.press("id:profile-library");
  await app.waitFor("id:agent-library");
  let pressed = false;
  try {
    await app.press("id:task-card-task-6");
    pressed = true;
  } catch (error) {
    if (!String(error).includes("no pressable view matches")) throw error;
  }
  expect(pressed).toBe(false);
  expect(app.shows("id:agent-library")).toBe(true);
  expect(app.shows("id:task-panel >> 整理项目进展 7")).toBe(false);
  expect(app.shows("整理项目进展，并给出下一步建议。")).toBe(false);
});

test("permission selection follows the active conversation", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:permission");
  expect(app.shows("text:需要确认")).toBe(false);
  await app.hover("id:permission");
  await app.waitFor("text:需要确认");
  await app.press("id:permission");
  await app.waitFor("id:permission-auto");
  expect(app.shows("text:由当前内核判断是否需要询问")).toBe(false);
  await app.hover("id:permission-auto");
  await app.waitFor("text:由当前内核判断是否需要询问");
  await app.press("id:permission-auto");
  await app.waitFor("对话权限，自动审批");
  await app.hover("id:composer");
  await app.hover("id:permission");
  await app.waitFor("text:自动审批");
  await app.press("id:agent-阿青");
  await app.waitFor("对话权限，需要确认");
  await app.press("id:permission");
  await app.press("id:permission-full");
  await app.waitFor("对话权限，完全访问");
  await app.press("id:agent-小满");
  await app.waitFor("对话权限，自动审批");
  await app.press("id:permission");
  await app.press("id:permission-ask");
  await app.waitFor("对话权限，需要确认");
  await app.press("id:agent-阿青");
  await app.waitFor("对话权限，完全访问");
  await app.press("id:permission");
  await app.press("id:permission-ask");
  await app.waitFor("对话权限，需要确认");
});

test("a permission chosen from a reply is reflected in the main composer", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 480, height: 780, colorScheme: "dark", reducedMotion: true });
  await app.waitFor("id:reply-assistant-17");
  await app.press("id:reply-assistant-17");
  await app.press("id:reply-permission");
  await app.press("id:reply-permission-full");
  await app.waitUntil(() => !app.shows("id:reply-permission-full"));
  await app.press("返回主对话");
  await app.waitFor("对话权限，完全访问");
  await app.press("id:permission");
  await app.press("id:permission-ask");
  await app.waitFor("对话权限，需要确认");
});

test("returning to an agent restores the part of history being read", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:reply-assistant-17");
  const visible = () => app.texts().filter(text => /^第 \d+ 件事/.test(text));
  await app.scroll("id:messages", -1150);
  await app.waitUntil(() => !app.shows("id:reply-assistant-17") && visible().length > 0);
  const history = visible().join("/");
  await app.press("id:agent-阿青");
  await app.waitFor("给阿青发消息");
  expect(app.shows("id:messages")).toBe(false);
  await app.press("id:agent-小满");
  await app.waitFor("给小满发消息");
  await app.waitUntil(() => visible().join("/") === history);
  expect(app.shows("id:reply-assistant-17")).toBe(false);
});
