import { expect, open, test } from "nsh/test";
// tests/acp.py --retry-ui restores the missing engine before the retry.
test("retry the original message without submitting the current draft", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 520, height: 680 });
  await app.waitFor("id:retry-missing");
  expect(app.shows("id:reconnect")).toBe(false);
  const retry = app.layout("id:retry-missing")!;
  const status = app.layout("id:status-missing")!;
  const message = app.layout("id:message-missing")!;
  expect(retry.x + retry.width <= status.x).toBe(true);
  expect(status.x + status.width <= message.x + message.width).toBe(true);
  await app.type("id:composer", "保留这份草稿");
  await app.hover("id:retry-missing");
  await app.waitFor("text:重新发送");
  await app.press("id:retry-missing");
  await app.waitUntil(() => !app.shows("id:retry-missing"));
  expect(app.value("id:composer")).toBe("保留这份草稿");
});
