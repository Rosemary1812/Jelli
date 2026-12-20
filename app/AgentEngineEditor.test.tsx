import { expect, open, test } from "nsh/test";

// tests/engine_editor_ui.py provides isolated CLIs and checks persistence after a daemon restart.
test("switch engines, save a model and its effort, then cancel a draft change", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 580, height: 700, reducedMotion: true });
  await app.waitFor("id:agent-小满");
  await app.press("id:avatar");
  await app.press("id:engine-settings");
  await app.waitFor("id:engine-model-0");
  expect(app.shows("id:engine-effort")).toBe(false);
  expect(app.texts().join("").includes("连接可用")).toBe(false);
  await app.press("id:engine-choice-pi");
  await app.waitFor("id:engine-dialog >> openai / local");
  expect(app.shows("id:engine-dialog >> Reasoner")).toBe(false);
  expect(app.texts().join("").includes("已读取模型")).toBe(false);
  await app.press("id:engine-choice-codex");
  await app.waitFor("id:engine-dialog >> Reasoner");
  await app.press("id:engine-model-0");
  await app.waitFor("id:engine-effort");
  await app.press("id:engine-effort");
  await app.press("高");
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
