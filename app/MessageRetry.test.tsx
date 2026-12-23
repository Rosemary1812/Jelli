import { expect, open, test } from "nsh/test";
// tests/acp.py --retry-ui restores the missing engine before the retry.
test("retry the original message without submitting the current draft", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 520, height: 680 });
  await app.waitFor("id:retry-missing");
  expect(app.shows("id:reconnect")).toBe(false);
  const icon = app.layout("id:retry-missing")!;
  const text = app.layout("text:整理一下这份笔记")!;
  expect(icon.x + icon.width <= text.x).toBe(true);
  expect(Math.abs(icon.y + icon.height / 2 - text.y - text.height / 2) <= 1).toBe(true);
  expect(app.shows("id:status-missing")).toBe(false);
  await app.hover("id:retry-missing");
  await app.wait(600);
  expect(app.shows("text:重新发送")).toBe(false);
  expect(app.layout("text:整理一下这份笔记")!.x).toBe(text.x);
  await app.type("id:composer", "保留这份草稿");
  await app.press("id:retry-missing");
  await app.waitUntil(() => !app.shows("id:retry-missing"));
  expect(app.value("id:composer")).toBe("保留这份草稿");
});
