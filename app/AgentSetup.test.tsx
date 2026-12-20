import { expect, open, test } from "nsh/test";

// Run via tests/onboarding_ui.py to use a fresh or pre-upgrade database and local ACP fixture.
test("new assistant connects before naming and starts with an empty composer", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 640, height: 780 });
  await app.waitFor("连接本地 Agent");
  expect(app.shows("id:composer")).toBe(false);
  expect(app.shows("助手名字")).toBe(false);
  await app.waitFor("id:choose-devin");
  await app.waitFor("连接 2 个 Agent");
  await app.press("id:choose-opencode");
  await app.waitFor("连接 Devin");
  await app.press("id:rescan");
  await app.waitUntil(() => app.enabled("id:rescan"));
  expect(app.shows("连接 Devin")).toBe(true);
  await app.press("id:toggle-all");
  await app.waitFor("连接 2 个 Agent");
  await app.press("id:toggle-all");
  expect(app.enabled("id:connect-agent")).toBe(false);
  await app.press("id:toggle-all");
  await app.press("id:choose-custom");
  await app.type("ACP 名称", "测试连接");
  await app.type("可执行文件", "/no-such-local-agent");
  await app.press("id:add-custom");
  await app.waitFor("连接 3 个 Agent");
  await app.press("id:connect-agent");
  await app.waitFor("已连接 2 个 Agent");
  await app.waitUntil(() => app.texts().some(t => t.includes("找不到 /no-such-local-agent")));
  await app.press("id:retry-custom");
  await app.waitFor("id:retry-custom");
  expect(app.shows("助手名字")).toBe(false);
  await app.press("id:use-opencode");
  await app.waitFor("使用 OpenCode 继续");
  await app.press("id:use-devin");
  await app.press("id:continue-setup");
  await app.waitFor("助手名字");
  expect(app.value("助手名字")).toBe("");
  expect(app.enabled("id:finish-setup")).toBe(false);
  await app.type("助手名字", "潮声");
  await app.press("id:finish-setup");
  await app.waitFor("给潮声发消息");
  expect(app.value("id:composer")).toBe("");
  expect(app.shows("id:conversation-starter")).toBe(false);
}, 90000);

test("migration keeps chat accessible and reconnects without renaming", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 920, height: 720 });
  await app.waitFor("之前的对话");
  expect(app.shows("id:composer")).toBe(false);
  await app.press("id:migrate-agent");
  await app.waitFor("为小岚更换本地 Agent");
  await app.press("返回聊天历史");
  await app.waitFor("之前的对话");
  await app.press("id:migrate-agent");
  await app.waitFor("id:choose-devin");
  await app.waitFor("连接 Devin");
  await app.press("id:connect-agent");
  await app.waitFor("给小岚发消息");
  expect(app.shows("之前的对话")).toBe(true);
  expect(app.shows("助手名字")).toBe(false);
}, 90000);

test("large inventory scrolls without hiding the connection count", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780 });
  await app.waitFor("连接 10 个 Agent");
  await app.scroll("id:detected-grid", 200);
  await app.press("id:choose-grok");
  await app.waitFor("连接 9 个 Agent");
  await app.press("id:toggle-all");
  await app.waitFor("连接 10 个 Agent");
}, 90000);

test("empty detection offers setup help and a reversible custom form", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 640, height: 800 });
  await app.waitFor("未找到本地 Agent");
  expect(app.shows("查看 Codex 安装说明 ↗")).toBe(true);
  expect(app.enabled("id:connect-agent")).toBe(false);
  await app.press("id:choose-custom");
  await app.press("id:add-custom");
  await app.waitFor("请填写 ACP 名称和可执行文件");
  await app.press("‹  返回选择");
  await app.waitFor("未找到本地 Agent");
}, 90000);

test("verified custom ACP stays available when another engine is chosen", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780 });
  await app.waitFor("连接 Devin");
  await app.press("id:choose-custom");
  await app.type("ACP 名称", "本机测试");
  await app.type("可执行文件", "devin");
  await app.type("启动参数", "acp");
  await app.press("切换为 JSON");
  expect(app.value("启动参数")).toBe('["acp"]');
  await app.press("id:add-custom");
  await app.waitFor("连接 2 个 Agent");
  await app.press("id:connect-agent");
  await app.waitFor("已连接 2 个 Agent");
  await app.press("id:use-devin");
  await app.press("id:continue-setup");
  await app.type("助手名字", "小岚");
  await app.press("id:finish-setup");
  await app.waitFor("给小岚发消息");
}, 90000);
