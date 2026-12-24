import { expect, open, test } from "nsh/test";
import { engineChoices } from "./engine-labels";

test("choose a real catalog entry without sending or opening settings", async () => {
  const app = await open("./App.tsx", { platform: "macos", reducedMotion: true });
  await app.waitFor("id:composer");
  await app.type("id:composer", "/tide");
  await app.waitFor("id:slash-tide-chart");
  await app.keyboard.press("enter");
  expect(app.value("id:composer")).toBe("$tide-chart ");
  await app.type("id:composer", "today");
  expect(app.value("id:composer")).toBe("$tide-chart today");
  expect(app.shows("id:slash-menu")).toBe(false);
}, 30000);

test("Pi offers API access for saved keys and existing API sessions without adding a fake engine", async () => {
  const pi = { kernel: "pi", id: "pi", name: "Pi", enabled: true, detected: true, model: "", path: "", command: "", args: [] };
  const codex = { ...pi, kernel: "codex", id: "codex", name: "Codex" };
  let configured = false;
  const client = { async localEngines() { return [codex, pi]; }, async hasOpenAiKey() { return configured; } };
  expect((await engineChoices(client)).showPiAuth).toBe(false);
  expect((await engineChoices(client, { kernel: "codex", provider: "openai" })).showPiAuth).toBe(false);
  const legacy = await engineChoices(client, { kernel: "pi", provider: "openai" });
  expect(legacy.showPiAuth).toBe(true);
  expect(legacy.list.length).toBe(2);
  configured = true;
  const choices = await engineChoices(client);
  expect(choices.showPiAuth).toBe(true);
  expect(choices.list.map(e => e.name).join(",")).toBe("Codex,Pi");
  expect((await engineChoices({ ...client, async localEngines() { return [codex]; } })).list.length).toBe(1);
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
  expect(app.shows("id:engine-pi-api")).toBe(false);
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
  await app.press("id:settings-tab-engines");
  await app.waitFor("id:engine-row-pi");
  expect(app.shows("id:engine-test")).toBe(false);
  await app.press("id:engine-row-codex");
  await app.waitFor("id:engine-codex >> id:engine-test");
  expect(app.shows("id:openai-configure")).toBe(false);
  await app.press("id:engine-row-pi");
  await app.waitFor("id:engine-pi >> id:engine-test");
  expect(app.shows("id:engine-codex >> id:engine-test")).toBe(false);
  await app.press("id:engine-row-pi");
  await app.waitFor("id:engine-test", { state: "gone" });
  await app.press("id:engine-row-pi");
  await app.waitFor("id:engine-toggle-pi");
  await app.press("id:engine-toggle-pi");
  await app.waitFor("id:engine-row-pi >> 已停用");
  expect(app.shows("id:engine-toggle-pi")).toBe(true);
  await app.press("关闭应用设置");
  await app.press("设置");
  await app.press("id:settings-tab-engines");
  await app.waitFor("id:engine-row-pi >> 已停用");
  await app.press("id:engine-row-pi");
  await app.waitFor("id:engine-toggle-pi");
  await app.press("id:engine-toggle-pi");
  await app.waitFor("id:engine-row-pi >> 已安装");
  await app.waitFor("启动配置");
  expect(app.shows("id:openai-configure")).toBe(false);
  expect(app.shows("id:openai-key")).toBe(false);
  expect(app.shows("id:openai-save")).toBe(false);
  await app.press("id:engine-test");
  await app.waitFor("连接可用");
  await app.press("重新扫描");
  await app.waitFor("扫描中…", { state: "gone" });
  await app.waitFor("id:engine-row-pi >> 连接可用");
  await app.press("id:engine-add");
  await app.waitFor("id:engine-row-claude", { state: "gone" });
  await app.press("id:engine-add");
  await app.waitFor("id:engine-custom");
  await app.press("id:engine-custom");
  await app.waitFor("保存连接");
  await app.press("取消编辑");
  await app.waitFor("保存连接", { state: "gone" });
  await app.waitFor("id:engine-row-pi");
}, 30000);

test("install from the list, cancel, retry and automatically detect the local CLI", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["en-US"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("Settings");
  await app.press("Settings");
  await app.press("id:settings-tab-engines");
  await app.waitFor("id:engine-install-claude");
  await app.press("id:engine-install-claude");
  await app.waitFor("id:installing-claude");
  await app.press("id:engine-install-claude");
  await app.waitFor("id:installing-claude", { state: "gone" });
  await app.press("id:engine-install-claude");
  await app.waitFor("id:installing-claude");
  await app.press("Close settings");
  await app.press("Settings");
  await app.press("id:settings-tab-engines");
  await app.waitFor("id:engine-connect-claude");
  expect(app.shows("id:engine-install-claude")).toBe(false);
}, 30000);
