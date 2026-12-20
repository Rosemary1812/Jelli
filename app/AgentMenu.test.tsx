import { expect, open, test } from "nsh/test";

// Use an isolated tests/ui_fixture.py --exchange workspace. This test never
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
  await app.waitUntil(() => !!app.menu());
  expect(app.menu()?.map(i => i.label).filter(Boolean)).toEqual(["标为未读", "置顶", "编辑 Agent…", "设为主 Agent…", "删除 Agent…"]);
  await app.chooseMenuItem("编辑 Agent…");
  await app.waitFor("id:identity-name");
  expect(app.value("id:identity-name")).toBe("阿青");
  await app.press("关闭设置");
  await app.rightClick(b);
  await app.waitUntil(() => !!app.menu());
  await app.chooseMenuItem("设为主 Agent…");
  await app.waitFor("id:agent-confirm");
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-confirm", { state: "gone" });
  await app.rightClick(b);
  await app.waitUntil(() => !!app.menu());
  await app.chooseMenuItem("删除 Agent…");
  await app.waitFor("id:agent-confirm");
  await app.press("取消");
  await app.rightClick(a);
  await app.waitUntil(() => !!app.menu());
  expect(app.menu()?.map(i => i.label)).not.toContain("删除 Agent…");
  await app.chooseMenuItem("标为未读");
  await app.waitFor("打开 小满 · 未读");
  await app.press("收起侧栏");
  await app.rightClick(b);
  await app.waitUntil(() => !!app.menu());
  await app.chooseMenuItem("置顶");
  // Allow the native menu to dismiss and the row to move into the pin group.
  await app.wait(350);
  await app.rightClick(b);
  await app.waitUntil(() => !!app.menu());
  expect(app.menu()?.map(i => i.label)).toContain("取消置顶");
  await app.closeMenu();
  expect(app.value("id:composer")).toBe("留在小满");
  await app.waitUntil(() => Object.entries(app.storage()).some(([key, value]) => key.startsWith("roster.pins.") && JSON.parse(value).length === 2));
  const reopened = await open("./App.tsx", { ...options, storage: app.storage() });
  await reopened.waitFor("打开 小满 · 未读");
  await reopened.rightClick(b);
  await reopened.waitUntil(() => !!reopened.menu());
  await reopened.chooseMenuItem("取消置顶");
  await reopened.wait(350);
  await reopened.press(a);
  await reopened.waitFor("打开 小满 · 未读", { state: "gone" });
}, 45000);
