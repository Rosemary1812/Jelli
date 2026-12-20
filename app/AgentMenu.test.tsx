import { expect, open, test } from "nsh/test";

// Use an isolated PERSONAL_CODEX=/usr/bin/false python3 tests/ui_fixture.py --exchange workspace. This test never
// confirms deletion or changes the main agent in the connected workspace.
test("agent actions target the clicked row without navigating or consuming a draft", async () => {
  const options = { platform: "macos" as const, localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true };
  const app = await open("./App.tsx", options);
  const a = "id:agent-小满", b = "id:agent-阿青";
  await app.waitFor(b);
  await app.waitUntil(() => Object.keys(app.storage()).some(key => key.startsWith("roster.read.v1.")));
  await app.clear("id:composer");
  await app.type("id:composer", "留在小满");
  await app.rightClick(b);
  await app.waitFor("id:agent-menu");
  for (const label of ["标为未读", "置顶", "编辑 Agent…", "设为主 Agent…", "删除 Agent…"]) {
    expect(app.shows(label)).toBe(true);
  }
  await app.press("编辑 Agent…");
  await app.waitFor("id:identity-name");
  expect(app.value("id:identity-name")).toBe("阿青");
  await app.press("关闭设置");
  await app.rightClick(b);
  await app.waitFor("id:agent-menu");
  await app.keyboard.press("end");
  await app.keyboard.press("up");
  expect(app.shows("id:agent-menu")).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("id:agent-confirm");
  expect(app.shows("更换主 Agent？")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-confirm", { state: "gone" });
  await app.rightClick(b);
  await app.waitFor("id:agent-menu");
  await app.press("删除 Agent…");
  await app.waitFor("id:agent-confirm");
  await app.press("取消");
  await app.rightClick(a);
  await app.waitFor("id:agent-menu");
  expect(app.shows("删除 Agent…")).toBe(false);
  expect(app.shows("取消置顶")).toBe(false);
  expect(app.shows("置顶")).toBe(false);
  await app.press("更换主 Agent");
  await app.waitFor("阿青");
  await app.press("阿青");
  await app.waitFor("id:agent-confirm");
  await app.press("取消");
  await app.rightClick(a);
  await app.waitFor("id:agent-menu");
  await app.press("标为未读");
  await app.waitFor("打开 小满 · 未读");
  await app.press("收起侧栏");
  await app.rightClick(b);
  await app.waitFor("id:agent-menu");
  await app.press("置顶");
  // Allow the menu to dismiss and the row to move to the start of the list.
  await app.wait(350);
  await app.rightClick(b);
  await app.waitFor("id:agent-menu");
  expect(app.shows("取消置顶")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-menu", { state: "gone" });
  expect(app.value("id:composer")).toBe("留在小满");
  await app.waitUntil(() => Object.entries(app.storage()).some(([key, value]) => key.startsWith("roster.pins.") && JSON.parse(value).length === 1));
  const reopened = await open("./App.tsx", { ...options, storage: app.storage() });
  await reopened.waitFor("打开 小满 · 未读");
  await reopened.rightClick(b);
  await reopened.waitFor("取消置顶");
  await reopened.press("取消置顶");
  await reopened.wait(350);
  await reopened.press(a);
  await reopened.waitFor("打开 小满 · 未读", { state: "gone" });
}, 45000);
