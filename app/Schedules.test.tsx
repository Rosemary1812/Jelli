import { expect, open, test } from "nsh/test";

test("Activity reschedules and cancels a reminder, and filters recurring schedules", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:avatar");
  await app.press("id:avatar");
  await app.waitFor("查看定时任务 晒衣服");
  await app.press("查看定时任务 晒衣服");
  await app.press("修改时间");
  await app.waitFor("id:schedule-time");
  await app.type("id:schedule-time", " ");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("backspace");
  await app.type("id:schedule-time", "2035-09-01 16:30");
  await app.press("保存时间");
  await app.waitFor("text:/16:30/");

  await app.press("取消任务");
  await app.press("确认取消");
  await app.waitFor("查看定时任务 晒衣服", { state: "gone" });
  await app.press("历史");
  await app.waitFor("查看定时任务 晒衣服");
  await app.press("重复");
  await app.waitFor("暂停 每日新闻");
  expect(app.shows("查看定时任务 晒衣服")).toBe(false);
  await app.press("暂停 每日新闻");
  await app.waitFor("启用 每日新闻");
  await app.press("已暂停");
  await app.press("启用 每日新闻");
  await app.waitFor("启用 每日新闻", { state: "gone" });
}, 60000);
