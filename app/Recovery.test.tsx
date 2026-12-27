import { expect, open, test } from "nsh/test";

// tests/recovery-ui.py supplies an isolated daemon with a deliberately unresponsive Pi.
test("a stalled stop exposes a working reconnect button", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:stop");
  await app.press("id:stop");
  await app.waitFor("强制重连");
  // The daemon allows reconnecting once the unacknowledged stop times out.
  await app.waitFor("连接超时", { timeout: 16000 });
  await app.press("id:reconnect");
  await app.waitUntil(() => !app.shows("id:reconnect"));
  await app.type("id:composer", "重连后的新请求");
  await app.press("id:send");
  await app.waitUntil(() => app.value("id:composer") === "");
  await app.waitFor("重连后的新请求");
  expect(app.shows("重连后的新请求")).toBe(true);
}, 30000);
