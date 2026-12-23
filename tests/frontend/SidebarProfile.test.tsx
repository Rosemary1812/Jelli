import { expect, open, test } from "nsh/test";

test("sidebar profile: single click, double click, cancel, save and reopen", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:avatar");
  await app.press("id:avatar");
  await app.waitFor("id:sidebar-profile-avatar");
  async function openProfile() {
    await app.press("id:sidebar-profile-avatar");
    expect(app.shows("id:profile-document")).toBe(false);
    await app.press("id:sidebar-profile-avatar");
    await app.waitFor("编辑档案");
  }
  await openProfile();
  await app.press("编辑档案");
  await app.type("id:profile-bio", "未保存");
  await app.press("取消");
  await openProfile();
  await app.press("编辑档案");
  expect(app.value("id:profile-bio")).toBe("");
  await app.type("id:profile-bio", "记录海岸水温");
  await app.press("保存");
  await app.waitUntil(() => !app.shows("id:profile-document"));
  await openProfile();
  expect(app.texts().some(s => s.includes("记录海岸水温"))).toBe(true);
  await app.press("名称与头像");
  await app.waitFor("id:identity-name");
  await app.press("关闭设置");
  await app.press("关闭助手面板");
  await app.press("id:agent-阿青");
  await app.waitFor("给阿青发消息");
  await app.press("id:avatar");
  await openProfile();
  expect(app.texts().some(s => s.includes("记录海岸水温"))).toBe(false);
  await app.press("编辑档案");
  expect(app.value("id:profile-duty")).toBe("整理观测记录");
});
