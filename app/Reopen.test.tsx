import { expect, open, test } from "nsh/test";

test("reopening a hidden window restores the chat and pending text", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:composer");
  await app.clear("id:composer");
  await app.type("id:composer", "稍后再发");
  const window = app.window("main");
  await window.pressClose();
  await app.waitUntil(() => window.state()?.visible === false);
  await app.reopen();
  await app.waitUntil(() => window.state()?.visible === true, { timeout: 1500 });
  expect(app.value("id:composer")).toBe("稍后再发");
});
