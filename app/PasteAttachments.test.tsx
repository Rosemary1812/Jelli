import { expect, open, test } from "nsh/test";

// Run against tests/ui_fixture.py. Use a standard macOS file for the Finder URL.
test("main and reply independently accept text, image bytes and local file URLs", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:reply-assistant-17");
  const paste = async (input: string, note: string) => {
    await app.clear(input);
    await app.paste(input, { files: ["app/assets/icon.png"] });
    await app.waitFor("预览 image.png");
    expect(app.value(input)).toBe("");
    await app.paste(input, { text: note });
    expect(app.value(input)).toBe(note);
    await app.paste(input, { text: "Finder fallback", uris: ["file:///System/Library/CoreServices/SystemVersion.plist"] });
    await app.waitFor("SystemVersion.plist");
    expect(app.value(input)).toBe(note);
    return app.value(input);
  };
  const main = await paste("id:composer", "主聊天草稿");
  await app.press("id:reply-assistant-17");
  await app.waitFor("id:reply-input");
  const reply = await paste("id:reply-input", "引用草稿");
  await app.press("关闭引用回复");
  expect(app.value("id:composer")).toBe(main);
  await app.press("id:reply-assistant-17");
  await app.waitFor("id:reply-input");
  expect(app.value("id:reply-input")).toBe(reply);
  await app.waitFor("SystemVersion.plist");
  await app.press("id:reply-panel >> 移除 SystemVersion.plist");
  await app.waitUntil(() => !app.shows("id:reply-panel >> SystemVersion.plist"));
  await app.waitFor("id:reply-panel >> 预览 image.png");
  expect(app.value("id:reply-input")).toBe(reply);
  await app.press("id:reply-clear-files");
  await app.waitUntil(() => !app.shows("id:reply-clear-files"));
  expect(app.value("id:reply-input")).toBe(reply);
  await app.press("关闭引用回复");
  await app.waitFor("预览 image.png");
  await app.press("预览 image.png");
  await app.waitFor("关闭图库");
  await app.press("关闭图库");
  await app.press("移除 image.png");
  await app.waitUntil(() => !app.shows("预览 image.png"));
  await app.waitFor("SystemVersion.plist");
  expect(app.value("id:composer")).toBe(main);
  await app.press("移除 SystemVersion.plist");
  await app.waitUntil(() => !app.shows("id:clear-files"));
  expect(app.value("id:composer")).toBe(main);
}, 60000);
