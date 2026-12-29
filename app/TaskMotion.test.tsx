import { expect, open, test } from "nsh/test";

for (const reducedMotion of [false, true]) {
  test(`task disclosure and record can reverse immediately (reducedMotion=${reducedMotion})`, async () => {
    const app = await open("./Harness.tsx", { platform: "macos", width: 1000, height: 780, reducedMotion, clock: {},
      localeSettings: { languages: ["zh-CN"] }, storage: { "harness.scene": "已完成" } });
    const row = "id:activity-task-demo-task", detail = "id:activity-detail-demo-task";
    await app.waitFor("id:avatar");
    await app.press("id:avatar");
    await app.waitFor(row);
    await app.press(row);
    await app.press(row);
    expect(app.shows(detail)).toBe(false);
    await app.press(row);
    await app.press(detail);
    await app.waitFor("id:task-detail-record");
    await app.press("id:task-detail-close");
    await app.waitFor("id:task-detail", { state: "gone" });
    await app.press(detail);
    await app.waitFor("id:task-detail-record");
    await app.keyboard.press("escape");
    await app.waitFor("id:task-detail", { state: "gone" });
    expect(app.shows(detail)).toBe(true);
  });
}
