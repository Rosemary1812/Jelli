import { expect, open, test } from "nsh/test";

// Run with tests/ui_fixture.py in a fresh workspace.
test("the experimental channel starts hidden and keeps its draft across disable and re-enable", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:agent-小满");
  expect(app.shows("id:channel-entry")).toBe(false);
  async function toggle(enable: boolean) {
    await app.press("设置");
    await app.waitFor("id:settings-tab-experiments");
    await app.press("id:settings-tab-experiments");
    await app.waitFor(enable ? "开启请示频道" : "关闭请示频道");
    await app.press("id:channel-switch");
    await app.waitFor(enable ? "关闭请示频道" : "开启请示频道");
    await app.press("关闭应用设置");
    await app.waitFor("id:app-settings", { state: "gone" });
  }
  await toggle(true);
  await app.press("id:channel-entry");
  await app.waitFor("id:channel-composer");
  await app.type("id:channel-composer", "保留频道草稿");
  await toggle(false);
  await app.waitFor("给小满发消息");
  expect(app.shows("id:channel-entry")).toBe(false);
  expect(app.shows("id:channel-composer")).toBe(false);
  await toggle(true);
  await app.press("id:channel-entry");
  await app.waitFor("id:channel-composer");
  expect(app.value("id:channel-composer")).toBe("保留频道草稿");
  await toggle(false);
}, 45000);
