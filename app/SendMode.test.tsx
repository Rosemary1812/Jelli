import { expect, open, test } from "nsh/test";

test("switching the global mode affects only new messages", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 740, reducedMotion: true });
  await app.waitFor("id:stop");
  for (const [choice, mode, text] of [["排队发送", "queue", "B"], ["立即引导", "steer", "C"]]) {
    await app.press("设置");
    await app.waitFor("id:app-settings");
    await app.press("id:chat-mode");
    await app.press(choice);
    await app.waitUntil(() => app.storage().chatSendMode === mode);
    await app.press("关闭应用设置");
    await app.type("id:composer", text);
    await app.press("id:send");
    await app.waitUntil(() => app.value("id:composer") === "");
    await app.waitFor(text);
    expect(app.shows("等待发送")).toBe(false);
    expect(app.shows("正在补充")).toBe(false);
  }
  await app.waitFor("EARLY");
  await app.waitFor("LAST");
  expect(app.shows("id:status-A")).toBe(false);
  expect(app.shows("未包含最新补充")).toBe(false);
  expect(app.shows("本轮已接收")).toBe(false);
});
