import { expect, open, test } from "nsh/test";

// Run against tests/ui_fixture.py. Reuse the imported image as a local Finder file.
test("main and reply independently accept text, image bytes and local file URLs", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:reply-assistant-17");
  const paste = async (input: string, note: string) => {
    await app.clear(input);
    await app.paste(input, { text: note });
    expect(app.value(input)).toBe(note);
    await app.paste(input, { files: ["app/assets/icon.png"] });
    await app.waitUntil(() => Boolean(app.value(input)?.includes("0-image.png")));
    const first = app.value(input) ?? "";
    expect(first.startsWith(note + "\n\n- `")).toBe(true);
    const path = first.split("`")[1];
    await app.paste(input, { text: "Finder fallback", uris: ["file://" + encodeURI(path)] });
    await app.waitUntil(() => Boolean(app.value(input)?.includes("0-0-image.png")));
    expect(app.value(input)?.includes("Finder fallback")).toBe(false);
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
}, 30000);
