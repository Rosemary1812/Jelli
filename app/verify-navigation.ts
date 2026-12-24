import { type App, expect, open, test } from "nsh/test";

export function verifyNavigation(workspace: string, capture?: (app: App, path: string) => Promise<unknown>, entry = "./App.tsx") {
  test(`${workspace}: profile library navigation`, async () => {
    const app = await open(entry, { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
    await app.waitFor("id:avatar");
    await capture?.(app, ".local/verification-evidence/live-before.png");
    await app.press("id:avatar");
    await app.waitFor("id:routines-section");
    await app.press("id:profile-library");
    await app.waitFor("id:agent-library");
    expect(app.shows("id:routines-section")).toBe(false);
    expect(app.shows("id:profile-activity")).toBe(false);
    await capture?.(app, ".local/verification-evidence/live-library.png");
    await app.press("关闭助手面板");
    await app.waitUntil(() => !app.shows("id:task-panel"));
    expect(app.shows("id:avatar")).toBe(true);
  });

  test(`${workspace}: sidebar and search navigation`, async () => {
    const app = await open(entry, { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
    await app.waitFor("id:avatar");
    await app.press("收起侧栏");
    expect(app.shows("展开侧栏")).toBe(true);
    await app.press("搜索工作区");
    await app.waitFor("id:agent-search-input");
    await app.type("id:agent-search-input", "jelli-verification-no-match-9f2c");
    await app.waitFor("没有找到匹配的结果");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:agent-search"));
    await app.press("展开侧栏");
    expect(app.shows("收起侧栏")).toBe(true);
  });
}
