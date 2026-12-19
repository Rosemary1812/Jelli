import { expect, open, test } from "nsh/test";

// tests/acp.py --ui prepares the local fixture executable and arguments.
test("select a custom ACP engine, chat, then deny and allow one tool call", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 580, height: 700 });
  await app.waitFor("id:agent-小满");
  await app.press("id:avatar");
  await app.press("id:engine-settings");
  await app.press("协议测试");
  await app.waitFor("切换到 协议测试");
  await app.press("id:engine-manage");
  await app.waitFor("id:local-engine-list");
  await app.press("关闭应用设置");
  await app.waitFor("切换到 协议测试");
  await app.press("id:engine-cancel");
  await app.waitUntil(() => !app.shows("id:engine-dialog"));
  await app.press("id:engine-settings");
  await app.waitFor("id:engine-dialog >> 验证并保存");
  await app.waitFor("id:engine-dialog >> Codex");
  expect(app.shows("当前使用 Codex · 默认模型")).toBe(false);
  expect(app.shows("此引擎使用本机 CLI 的模型配置。")).toBe(false);
  expect(app.shows("新启动的任务使用 Codex。")).toBe(false);
  await app.press("协议测试");
  await app.press("id:engine-apply");
  await app.waitUntil(() => !app.shows("id:engine-dialog"));
  await app.press("关闭事项面板");
  for (const [decision, result] of [["拒绝", "False:reject_once"], ["仅批准本次", "True:allow_once"]]) {
    await app.type("id:composer", "请执行测试");
    await app.press("id:send");
    await app.waitFor(decision, { timeout: 20000 });
    await app.press(decision);
    await app.waitFor(result, { timeout: 20000 });
  }
  expect(app.shows("True:allow_once")).toBe(true);
}, 180000);
