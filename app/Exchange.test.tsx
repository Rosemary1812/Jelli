import { expect, open, test } from "nsh/test";

// Seed with tests/ui_fixture.py --exchange in an isolated PERSONAL_HOME.
test("the English link counts sent and received messages together", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["en-US"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("2 messages with 阿青");
  expect(app.shows("id:exchange-msg-6")).toBe(false);
});

test("both directions open a read-only history without copying private text to chat", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:exchange-msg-5");
  await app.waitFor("与 阿青 交流了 2 条消息");
  expect(app.shows("id:exchange-msg-6")).toBe(false);
  expect(app.shows("已联系 阿青")).toBe(false);
  await app.waitFor("id:message-msg-7");
  expect(app.shows("id:message-msg-5")).toBe(false);
  expect(app.shows("id:reply-msg-6")).toBe(false);
  await app.window("main").screenshot(".local/a1.png");
  await app.press("id:exchange-msg-5");
  await app.waitFor("id:private-msg-5");
  await app.waitFor("id:private-msg-6");
  await app.waitFor("id:exchange-time-msg-5");
  expect(app.shows("id:exchange-time-msg-6")).toBe(false);
  expect(app.shows("给小满发消息")).toBe(false);
  expect(app.shows("id:message-msg-7")).toBe(false);
  await app.window("main").screenshot(".local/a2.png");
  await app.press("id:close-exchange");
  await app.waitFor("给小满发消息");
  await app.window("main").screenshot(".local/a3.png");
  const previous = app.value("id:composer");
  await app.type("id:composer", "保留这条草稿");
  await app.press("id:exchange-msg-5");
  await app.waitFor("id:private-msg-6");
  await app.keyboard.press("escape");
  await app.waitFor("id:composer");
  expect(app.value("id:composer")).toBe(previous + "保留这条草稿");
  await app.press("id:exchange-msg-5");
  await app.waitFor("id:private-msg-5");
  await app.press("前往 阿青 的聊天");
  await app.waitFor("给阿青发消息");
  await app.waitFor("与 小满 交流了 2 条消息");
  expect(app.shows("已联系 小满")).toBe(false);
  await app.window("main").screenshot(".local/a4.png");
  await app.press("与 小满 交流了 2 条消息");
  await app.waitFor("id:exchange-history");
  await app.window("main").screenshot(".local/a5.png");
  await app.press("id:close-exchange");
  await app.waitFor("给阿青发消息");
});
