import { expect, open, test } from "nsh/test";

for (const scheme of ["light", "dark"] satisfies ("light" | "dark")[]) {
  test(`${scheme}: settings and appearance survive reopening`, async () => {
    const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, colorScheme: scheme, reducedMotion: true });
    await app.waitFor("id:agent-roster");
    expect(app.shows("打开 GitHub 仓库")).toBe(true);
    await app.press("设置");
    await app.waitFor("id:app-settings");
    const lift = scheme === "dark" ? "#424242ff" : "#ffffffff";
    await app.waitUntil(() => app.viewStyle("id:settings-tab-general")?.backgroundColor === lift);
    await app.waitUntil(() => app.viewStyle("id:chat-font-16")?.backgroundColor === lift);
    await app.press("深色");
    await app.waitUntil(() => app.storage().appearance === "dark");
    await app.waitUntil(() => app.viewStyle("id:agent-roster")?.backgroundColor === "#202020ff");
    await app.press("大字号");
    await app.waitUntil(() => app.storage().chatFontSize === "19");
    await app.press("排队发送");
    await app.waitUntil(() => app.storage().chatSendMode === "queue");
    await app.press("快捷键");
    await app.waitFor("打开选中结果");
    for (const label of ["常用操作", "新建 Agent", "打开或关闭工作区搜索", "键盘操作", "发送消息", "换行", "关闭当前浮层或面板", "切换搜索结果",
      "⌘", "N", "K", "↩", "⇧", "Esc", "↑", "↓"]) {
      expect(app.shows(`id:app-settings >> ${label}`)).toBe(true);
    }
    await app.press("关于");
    await app.waitFor("Jelli · 水母");
    await app.press("本机引擎");
    await app.waitFor("扫描中…", { state: "gone" });
    await app.press("id:engine-add");
    await app.waitFor("添加自定义 ACP 引擎");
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
    await next.waitUntil(() => next.viewStyle("id:chat-mode-queue")?.backgroundColor === "#424242ff");
    await next.press("立即引导");
    await next.waitUntil(() => next.storage().chatSendMode === "steer");
    expect(next.storage().appearance).toBe("dark");
    expect(next.storage().chatFontSize).toBe("19");
    await next.waitUntil(() => next.viewStyle("id:chat-font-19")?.backgroundColor === "#424242ff");
  });
}
