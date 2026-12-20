import { open, test } from "nsh/test";

test("reconnect an offline daemon and retry the routine switch", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780 });
  await app.waitFor("id:avatar");
  await app.press("id:avatar");
  await app.waitFor("暂停 每周提醒");
  await app.press("暂停 每周提醒");

  await app.waitFor("id:reconnect", { timeout: 15000 });
  await app.press("启用 每周提醒");
  await app.waitFor("text:/未能更改例行任务/");
  await app.press("id:reconnect");
  await app.waitFor("id:reconnect", { state: "gone", timeout: 15000 });

  await app.press("启用 每周提醒");
  await app.waitFor("暂停 每周提醒");
  await app.waitFor("text:/未能更改例行任务/", { state: "gone" });
}, 60000);
