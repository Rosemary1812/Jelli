import { expect, open, test } from "nsh/test";

test("create an assistant from either sidebar and preserve the original draft", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, colorScheme: "light", reducedMotion: true });
  await app.waitFor("新建 Agent");
  await app.press("收起侧栏");
  await app.waitFor("展开侧栏");
  await app.press("新建 Agent");
  await app.waitFor("id:identity-name");
  await app.type("id:identity-name", "取消创建");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:identity-name"));
  expect(app.shows("id:agent-取消创建")).toBe(false);
  await app.press("展开侧栏");
  await app.type("id:composer", "保留未发出的草稿");
  await app.press("新建 Agent");
  await app.waitFor("id:identity-name");
  expect(app.value("id:identity-name")).toBe("");
  await app.type("id:identity-name", "小满");
  await app.press("创建 Agent");
  await app.waitFor("已有同名 Agent，请选择该身份或使用新名字");
  await app.clear("id:identity-name");
  await app.type("id:identity-name", "小星");
  await app.press("薄荷");
  await app.press("海星");
  await app.press("创建 Agent");
  await app.waitFor("给小星发消息");
  expect(app.value("id:composer")).toBe("");
  const input = () => app.layout("id:composer")!;
  await app.waitFor("id:welcome-hint");
  expect(app.shows("id:messages")).toBe(false);
  for (const height of [780, 520]) {
    await app.setViewport(1000, height);
    const hint = app.layout("id:welcome-hint")!;
    expect(hint.y > 0 && hint.y + hint.height < input().y).toBe(true);
    expect(Math.abs(input().y + input().height / 2 - height / 2) < 60).toBe(true);
  }
  const singleLine = input().height;
  await app.paste("id:composer", { text: "第一行\n第二行" });
  await app.waitUntil(() => input().height > singleLine);
  expect(app.shows("id:welcome-hint")).toBe(false);
  expect(input().y + input().height < 520).toBe(true);
  await app.clear("id:composer");
  await app.waitFor("id:welcome-hint");
  await app.press("id:avatar");
  await app.waitFor("id:task-panel");
  await app.press("关闭助手面板");
  await app.waitFor("id:welcome-hint");
  await app.press("id:agent-小满");
  await app.waitFor("给小满发消息");
  expect(app.value("id:composer")).toBe("保留未发出的草稿");
});

test("create with Return on a narrow dark window", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 480, height: 780, colorScheme: "dark", reducedMotion: true });
  await app.waitFor("编辑助手");
  await app.setViewport(480, 780);
  if (app.shows("切换 Agent")) await app.press("切换 Agent");
  await app.press("新建 Agent");
  await app.waitFor("id:identity-name");
  await app.type("id:identity-name", "小蓝");
  await app.keyboard.press("enter");
  await app.waitFor("给小蓝发消息");
  await app.waitFor("id:welcome-hint");
  const bubble = app.layout("id:welcome-hint")!;
  expect(bubble.x > 0 && bubble.x + bubble.width <= 480).toBe(true);
  expect(bubble.y + bubble.height < app.layout("id:composer")!.y).toBe(true);
});

// Run against the isolated Codex and Pi CLIs in tests/creation_ui.py.
test("select a model after switching kernels and preserve the main assistant", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, colorScheme: "light", reducedMotion: true });
  await app.waitFor("新建 Agent");
  await app.press("新建 Agent");
  await app.waitFor("id:identity-name");
  await app.type("id:identity-name", "小岛");
  await app.press("id:create-engine");
  await app.waitFor("id:create-model--fixture-reasoner");
  await app.waitFor("id:create-kernel-pi");
  await app.press("id:create-kernel-pi");
  await app.waitFor("id:create-model-fixture-local");
  expect(app.shows("id:create-model--fixture-reasoner")).toBe(false);
  expect(app.shows("id:create-kernel-openai-api")).toBe(false);
  expect(app.shows("id:create-pi-api")).toBe(false);
  await app.press("id:create-model-fixture-local");
  await app.waitFor("id:identity-preview");
  await app.press("id:create-engine");
  await app.waitFor("id:create-model-fixture-local");
  await app.keyboard.press("escape");
  await app.waitFor("id:create-engine");
  expect(app.value("id:identity-name")).toBe("小岛");
  await app.press("创建 Agent");
  await app.waitFor("给小岛发消息");
}, 30000);
