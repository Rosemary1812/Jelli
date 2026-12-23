import { expect, open, test } from "nsh/test";

// tests/history_resend_ui.py restores a failed message with a file and a later sent message.
test("resend a historical failure without replacing the current draft", async () => {
  const app = await open("./App.tsx", {
    platform: "macos", localeSettings: { languages: ["zh-CN"] },
    width: 520, height: 740, reducedMotion: true,
  });
  await app.waitFor("id:resend-history");
  const icon = app.layout("id:resend-history")!;
  const text = app.layout("text:请整理这份笔记。")!;
  expect(icon.x + icon.width <= text.x).toBe(true);
  expect(Math.abs(icon.y + icon.height / 2 - text.y - text.height / 2) <= 1).toBe(true);
  expect(app.shows("id:status-history")).toBe(false);
  await app.hover("id:resend-history");
  await app.wait(600);
  expect(app.shows("text:重新发送")).toBe(false);
  expect(app.layout("text:请整理这份笔记。")!.x).toBe(text.x);
  expect(app.shows("id:resend-later")).toBe(false);
  await app.type("id:composer", "保留这份草稿");
  await app.press("id:resend-history");
  await app.waitFor("text:OK");
  expect(app.value("id:composer")).toBe("保留这份草稿");
  expect(app.shows("id:message-history")).toBe(true);
});
