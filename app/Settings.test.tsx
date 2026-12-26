import { expect, open, test } from "nsh/test";

test("settings stay centered at the same height across sections and fit short windows", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, colorScheme: "light", reducedMotion: true });
  await app.waitFor("id:agent-roster");
  await app.press("设置");
  await app.waitFor("id:app-settings");
  // Dialog's own testID covers the backdrop. Measure the two panels inside it.
  const dialog = () => {
    const nav = app.layout("id:settings-navigation")!;
    const body = app.layout("id:settings-body")!;
    return { x: nav.x, y: nav.y, width: body.x + body.width - nav.x, height: body.y + body.height - nav.y };
  };
  for (const [width, height, expectedHeight] of [[1000, 780, 640], [560, 520, 492]]) {
    await app.setViewport(width, height);
    const initial = dialog();
    expect(initial.height).toBe(expectedHeight);
    expect(initial.y).toBe((height - expectedHeight) / 2);
    expect(initial.x).toBe((width - initial.width) / 2);
    for (const section of ["engines", "shortcuts", "experiments", "about", "general"]) {
      const tab = `id:settings-tab-${section}`;
      await app.press(tab);
      await app.waitUntil(() => app.viewStyle(tab)?.backgroundColor === "#ffffffff");
      expect(app.viewStyle(tab)?.boxShadow).toBeUndefined();
      expect(dialog()).toEqual(initial);
    }
  }
});

for (const scheme of ["light", "dark"] satisfies ("light" | "dark")[]) {
  test(`${scheme}: General selectors keep aligned chevrons and respond to selection`, async () => {
    const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, colorScheme: scheme, reducedMotion: true });
    await app.waitFor("id:agent-roster");
    await app.press("设置");
    await app.waitFor("id:app-settings");
    const selected = scheme === "dark" ? "#424242ff" : "#ffffffff";
    const hovered = scheme === "dark" ? "#4c4c4cff" : "#f0f0f0ff";
    await app.hover("id:settings-tab-general");
    await app.waitUntil(() => app.viewStyle("id:settings-tab-general")?.backgroundColor === hovered);
    await app.hover("id:chat-font");
    await app.waitUntil(() => app.viewStyle("id:settings-tab-general")?.backgroundColor === selected);
    for (const [id, option] of [["language", "English"], ["appearance", "跟随系统"], ["chat-font", "大"]]) {
      const chevron = `id:${id}-chevron`;
      await app.waitFor(chevron);
      expect(app.layout(chevron)?.width).toBe(16);
      expect(app.layout(chevron)?.height).toBe(16);
      await app.press(`id:${id}`);
      await app.waitFor(option);
      await app.keyboard.press("escape");
    }
    await app.press("id:appearance");
    await app.press("深色");
    await app.waitUntil(() => app.storage().appearance === "dark");
    await app.press("id:chat-font");
    await app.press("大");
    await app.waitUntil(() => app.storage().chatFontSize === "19");
  });

  test(`${scheme}: settings and appearance survive reopening`, async () => {
    const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, colorScheme: scheme, reducedMotion: true });
    await app.waitFor("id:agent-roster");
    expect(app.shows("打开 GitHub 仓库")).toBe(true);
    await app.press("设置");
    await app.waitFor("id:app-settings");
    const lift = scheme === "dark" ? "#424242ff" : "#ffffffff";
    await app.waitUntil(() => app.viewStyle("id:settings-tab-general")?.backgroundColor === lift);
    await app.waitFor("id:chat-font >> 标准");
    await app.press("id:appearance");
    await app.press("深色");
    await app.waitUntil(() => app.storage().appearance === "dark");
    await app.waitUntil(() => app.viewStyle("id:agent-roster")?.backgroundColor === "#202020ff");
    await app.press("id:chat-font");
    await app.press("大");
    await app.waitUntil(() => app.storage().chatFontSize === "19");
    await app.press("id:chat-mode");
    await app.press("排队发送");
    await app.waitUntil(() => app.storage().chatSendMode === "queue");
    await app.press("快捷键");
    await app.waitFor("打开选中结果");
    for (const label of ["常用操作", "新建 Agent", "打开或关闭工作区搜索", "键盘操作", "发送消息", "换行", "关闭当前浮层或面板", "切换搜索结果",
      "⌘", "N", "K", "↩", "⇧", "Esc", "↑", "↓"]) {
      expect(app.shows(`id:app-settings >> ${label}`)).toBe(true);
    }
    await app.press("关于");
    await app.waitFor("A personal workspace for local AI agents.");
    await app.press("本机引擎");
    await app.waitFor("扫描中…", { state: "gone" });
    await app.waitFor("id:engine-custom");
    expect(app.shows("用量")).toBe(false);
    await app.hover("关闭应用设置");
    await app.waitFor("Esc");
    await app.keyboard.press("escape");
    await app.waitFor("id:app-settings", { state: "gone" });
    await app.press("收起侧栏");
    await app.press("设置");
    await app.waitFor("id:app-settings");
    expect(app.shows("管理当前助手 ›")).toBe(false);
    await app.press("关闭应用设置");
    await app.press("id:avatar");
    await app.waitFor("id:task-panel");
    await app.press("id:engine-settings");
    await app.waitFor("id:engine-dialog");
    const next = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, colorScheme: "light", storage: app.storage(), reducedMotion: true });
    await next.waitFor("id:agent-roster");
    await next.waitUntil(() => next.viewStyle("id:agent-roster")?.backgroundColor === "#202020ff");
    await next.press("设置");
    await next.waitFor("id:app-settings");
    await next.waitFor("id:chat-mode >> 排队发送");
    await next.press("id:chat-mode");
    await next.press("立即引导");
    await next.waitUntil(() => next.storage().chatSendMode === "steer");
    expect(next.storage().appearance).toBe("dark");
    expect(next.storage().chatFontSize).toBe("19");
    await next.waitFor("id:chat-font >> 大");
  });
}
