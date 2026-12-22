import { expect, open, test } from "nsh/test";
import { engineChoices } from "./engine-labels";

test("OpenAI API is separate from Codex and Pi, including when the old key is removed", async () => {
  const pi = { kernel: "pi", id: "pi", name: "Pi", enabled: true, detected: true, model: "", path: "", command: "", args: [] };
  const codex = { ...pi, kernel: "codex", id: "codex", name: "Codex" };
  let configured = false;
  const client = { async localEngines() { return [codex, pi]; }, async hasOpenAiKey() { return configured; } };
  expect((await engineChoices(client)).length).toBe(2);
  expect((await engineChoices(client, { kernel: "pi", provider: "openai" }))[2].name).toBe("OpenAI API");
  configured = true;
  expect((await engineChoices(client)).map(e => e.name).join(",")).toBe("Codex,Pi,OpenAI API");
  expect((await engineChoices({ ...client, async localEngines() { return [codex]; } })).length).toBe(1);
});

// tests/engine_editor_ui.py provides isolated CLIs and checks persistence after a daemon restart.
test("switch engines, save a model and its effort, then cancel a draft change", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 580, height: 700, reducedMotion: true });
  await app.waitFor("id:avatar");
  await app.press("id:avatar");
  await app.press("id:engine-settings");
  await app.waitFor("id:engine-model-0");
  expect(app.shows("id:engine-effort")).toBe(false);
  expect(app.texts().join("").includes("连接可用")).toBe(false);
  await app.press("id:engine-choice-pi");
  await app.waitFor("id:engine-model-0 >> local");
  expect(app.shows("id:engine-choice-openai-api")).toBe(false);
  expect(app.texts().join("").includes("fixture / local")).toBe(false);
  expect(app.shows("id:engine-dialog >> Reasoner")).toBe(false);
  expect(app.texts().join("").includes("已读取模型")).toBe(false);
  await app.press("id:engine-choice-codex");
  await app.waitFor("id:engine-dialog >> Reasoner");
  await app.press("id:engine-model-0");
  await app.waitFor("id:engine-effort >> 默认");
  await app.dragAndHold("label:思考强度，默认", { x: 350, y: 0 });
  try {
    await app.waitFor("id:engine-effort >> 高");
  } finally {
    await app.drop();
  }
  await app.waitFor("id:engine-effort >> 高");
  await app.drag("label:思考强度，高", { x: -350, y: 0 });
  await app.waitFor("id:engine-effort >> 默认");
  await app.drag("label:思考强度，默认", { x: 350, y: 0 });
  await app.waitFor("id:engine-effort >> 高");
  await app.press("id:engine-apply");
  await app.waitFor("id:engine-dialog", { state: "gone" });
  await app.press("id:engine-settings");
  await app.waitFor("id:engine-effort >> 高");
  await app.press("id:engine-model-default");
  await app.waitFor("id:engine-effort", { state: "gone" });
  await app.press("id:engine-cancel");
  await app.waitFor("id:engine-dialog", { state: "gone" });
}, 30000);

test("manage installed engines without erasing a successful test on rescan", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:agent-roster");
  await app.press("设置");
  await app.press("本机引擎");
  await app.waitFor("id:engine-row-pi");
  expect(app.shows("id:engine-test")).toBe(false);
  await app.press("id:engine-row-codex");
  await app.waitFor("id:engine-codex >> id:engine-test");
  await app.press("id:engine-row-pi");
  await app.waitFor("id:engine-pi >> id:engine-test");
  expect(app.shows("id:engine-codex >> id:engine-test")).toBe(false);
  await app.press("id:engine-row-pi");
  await app.waitFor("id:engine-test", { state: "gone" });
  await app.press("id:engine-toggle-pi");
  await app.waitFor("id:engine-row-pi >> 已停用");
  expect(app.shows("启动配置")).toBe(false);
  await app.press("关闭应用设置");
  await app.press("设置");
  await app.press("本机引擎");
  await app.waitFor("id:engine-row-pi >> 已停用");
  await app.press("id:engine-toggle-pi");
  await app.waitFor("id:engine-row-pi >> 已安装");
  await app.press("id:engine-row-pi");
  await app.press("id:engine-test");
  await app.waitFor("连接可用");
  await app.press("重新扫描");
  await app.waitFor("扫描中…", { state: "gone" });
  await app.waitFor("id:engine-row-pi >> 连接可用");
  await app.press("id:engine-add");
  await app.press("添加自定义 ACP 引擎");
  await app.waitFor("保存连接");
  await app.press("取消编辑");
  await app.press("返回引擎列表");
  await app.waitFor("id:engine-row-pi");
}, 30000);

test("OpenAI credentials are write-only and never change the Codex model list", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["en-US"] }, width: 940, height: 720, reducedMotion: true });
  await app.waitFor("Settings");
  await app.press("Settings");
  await app.press("id:settings-tab-openai");
  await app.waitFor("id:openai-key");
  await app.type("id:openai-key", "sk-test-example-key-1234567890");
  await app.press("id:openai-save");
  await app.waitFor("id:openai-remove");
  expect(app.value("id:openai-key")).toBe("");
  await app.press("Close settings");
  await app.press("id:avatar");
  await app.press("id:engine-settings");
  await app.waitFor("id:engine-dialog >> Reasoner");
  await app.waitFor("id:engine-choice-openai-api");
  await app.press("id:engine-choice-openai-api");
  await app.waitFor("id:engine-model-0 >> API model");
  expect(app.shows("id:engine-dialog >> Reasoner")).toBe(false);
  expect(app.shows("id:engine-dialog >> OpenAI API Key")).toBe(false);
  await app.press("id:engine-choice-codex");
  await app.waitFor("id:engine-dialog >> Reasoner");
  expect(app.shows("id:engine-dialog >> API model")).toBe(false);
  await app.press("id:engine-cancel");
  await app.keyboard.press("escape");
  await app.press("Settings");
  await app.press("id:settings-tab-openai");
  await app.waitFor("id:openai-remove");
  expect(app.value("id:openai-key")).toBe("");
  await app.press("id:openai-remove");
  await app.press("id:openai-confirm-remove");
  await app.waitFor("id:openai-remove", { state: "gone" });
}, 45000);
