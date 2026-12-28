import { expect, open, test } from "nsh/test";

// tests/recovery-ui.py keeps the first reply streaming until the test stops it.
test("stop a streaming reply while keeping the main and quoted drafts", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 480, height: 780, reducedMotion: true });
  await app.setViewport(480, 780);
  await app.waitFor("id:stop");
  expect(app.shows("id:send")).toBe(true);
  expect(app.enabled("id:send")).toBe(false);
  const editorWidth = app.layout("id:composer")!.width;
  const permissionX = app.layout("id:permission")!.x;
  await app.type("id:composer", "主聊天草稿");
  expect(app.layout("id:composer")!.width).toBe(editorWidth);
  expect(app.layout("id:permission")!.x).toBe(permissionX);
  expect(app.enabled("id:send")).toBe(true);
  expect(app.enabled("id:stop")).toBe(true);

  await app.clear("id:composer");
  expect(app.shows("id:send")).toBe(true);
  expect(app.enabled("id:send")).toBe(false);
  expect(app.layout("id:composer")!.width).toBe(editorWidth);
  expect(app.layout("id:permission")!.x).toBe(permissionX);
  await app.type("id:composer", "主聊天草稿");
  await app.press("引用回复");
  await app.waitFor("id:reply-stop");
  expect(app.shows("id:reply-send")).toBe(true);
  expect(app.enabled("id:reply-send")).toBe(false);
  const replyWidth = app.layout("id:reply-input")!.width;
  await app.type("id:reply-input", "引用草稿");
  expect(app.layout("id:reply-input")!.width).toBe(replyWidth);
  expect(app.shows("id:reply-send")).toBe(true);
  expect(app.enabled("id:reply-send")).toBe(true);
  await app.press("id:reply-stop");
  await app.waitFor("id:reply-stop", { state: "gone" });
  expect(app.value("id:reply-input")).toBe("引用草稿");

  await app.press("关闭引用回复");
  expect(app.value("id:composer")).toBe("主聊天草稿");
  await app.waitUntil(() => !app.shows("id:stop"));
  expect(app.shows("id:send")).toBe(true);
  await app.press("id:send");
  await app.waitUntil(() => app.value("id:composer") === "");
});
