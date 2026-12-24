import { expect, open, test } from "nsh/test";

test("saved guidance follows its chat and can be continued after stopping", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 960, height: 680, reducedMotion: true });
  await app.waitFor("id:stop");
  await app.waitFor("id:waiting-still");
  for (const text of ["改成三天", "只保留室内活动"]) {
    await app.type("id:composer", text);
    await app.press("id:send");
    await app.waitUntil(() => app.value("id:composer") === "");
    await app.waitFor(text);
  }
  expect(app.shows("暂未生效，当前回复结束后可继续")).toBe(false);
  expect(app.shows("等待发送")).toBe(false);
  await app.press("id:agent-阿青");
  await app.waitFor("给阿青发消息");
  expect(app.shows("id:waiting-avatar")).toBe(false);
  expect(app.shows("改成三天")).toBe(false);
  await app.press("id:agent-Fixture");
  await app.waitFor("只保留室内活动");
  await app.press("id:stop");
  await app.waitFor("重新发送");
  expect(app.shows("id:waiting-avatar")).toBe(false);
  expect(app.shows("继续补充")).toBe(false);
  await app.waitFor("id:status-A");
  expect(app.shows("text:执行已停止")).toBe(false);
  await app.hover("id:status-A");
  await app.waitFor("text:继续执行");
  await app.press("id:status-A");
  await app.waitFor("三天室内");
  await app.waitUntil(() => !app.shows("重新发送"));
});
