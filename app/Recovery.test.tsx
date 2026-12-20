import { expect, open, test } from "nsh/test";
import { Personal } from "personal/native";

// tests/recovery-ui.py supplies an isolated daemon with a deliberately unresponsive Pi.
test("a stalled stop exposes a working reconnect button", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:reconnect");
  await Personal.stop("");
  await app.waitFor("强制重连");
  await app.press("id:reconnect");
  await app.waitUntil(() => !app.shows("id:reconnect"));
  await app.type("id:composer", "重连后的新请求");
  await app.press("id:send");
  await app.waitUntil(() => app.value("id:composer") === "");
  await app.waitFor("重连后的新请求");
  expect(app.shows("重连后的新请求")).toBe(true);
});
