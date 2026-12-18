import { expect, open, test } from "nsh/test";

test("developer tools are opt-in and close when disabled", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:avatar");
  await app.press("设置");
  await app.press("开发者");
  expect(app.shows("打开开发者工具")).toBe(false);
  await app.press("开启调试");
  await app.waitFor("打开开发者工具");
  await app.press("打开开发者工具");
  const tools = app.window("developer-tools");
  await app.waitUntil(() => !!tools.state());
  await tools.pressClose();
  await app.press("设置");
  await app.press("开发者");
  await app.press("关闭调试");
  await app.waitFor("开启调试");
  expect(app.shows("打开开发者工具")).toBe(false);
}, 90000);
