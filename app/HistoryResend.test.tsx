import { expect, open, test } from "nsh/test";

// tests/history_resend_ui.py restores a failed message with a file and a later sent message.
test("resend a historical failure without replacing the current draft", async () => {
  const app = await open("./App.tsx", {
    platform: "macos", localeSettings: { languages: ["zh-CN"] },
    width: 520, height: 740, reducedMotion: true,
  });
  await app.waitFor("id:resend-history");
  const resend = app.layout("id:resend-history")!;
  const status = app.layout("id:status-history")!;
  const text = app.layout("text:请整理这份笔记。")!;
  expect(resend.x + resend.width <= status.x && status.x + status.width <= text.x).toBe(true);
  const center = resend.y + resend.height / 2;
  expect(Math.abs(center - status.y - status.height / 2) <= 1).toBe(true);
  expect(Math.abs(center - text.y - text.height / 2) <= 1).toBe(true);
  expect(app.shows("id:resend-later")).toBe(false);
  expect(app.shows("text:重新发送")).toBe(false);
  await app.hover("id:resend-history");
  await app.waitFor("text:重新发送");
  await app.type("id:composer", "保留这份草稿");
  await app.press("id:resend-history");
  await app.waitFor("text:OK");
  expect(app.value("id:composer")).toBe("保留这份草稿");
  expect(app.shows("id:message-history")).toBe(true);
  await app.wait(600);
  await app.waitFor("id:resend-partial");
  await app.press("id:resend-partial");
  expect(app.shows("id:confirm-resend-partial")).toBe(false);
  await app.wait(600);
});
