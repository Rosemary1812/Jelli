import { open, test } from "nsh/test";

// Run with tests/ui_fixture.py against a fresh workspace.
test("the default applies to new agents and leaves existing chats alone", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 880, reducedMotion: true });
  await app.waitFor("id:agent-小满");
  await app.press("设置");
  await app.waitFor("id:default-permission");
  await app.press("id:default-permission");
  await app.press("完全访问");
  await app.waitFor("text:/默认获得完全访问权限/");
  await app.press("关闭应用设置");
  await app.waitFor("对话权限，需要确认");
  await app.press("新建 Agent");
  await app.waitFor("id:identity-name");
  await app.type("id:identity-name", "小星");
  await app.press("创建 Agent");
  await app.waitFor("给小星发消息");
  await app.waitFor("对话权限，完全访问");
  await app.press("设置");
  await app.waitFor("text:/默认获得完全访问权限/");
  await app.press("id:default-permission");
  await app.press("自动审批");
  await app.waitFor("text:/未指定时使用此设置/");
  await app.press("关闭应用设置");
  await app.waitFor("对话权限，完全访问");
}, 45000);
