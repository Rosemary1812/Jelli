import { expect, open, test } from "nsh/test";

for (const scheme of ["light", "dark"] satisfies ("light" | "dark")[]) {
  test(`${scheme}: settings and appearance survive reopening`, async () => {
    const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780, colorScheme: scheme, reducedMotion: true });
    await app.waitFor("id:agent-roster");
    expect(app.shows("打开 GitHub 仓库")).toBe(true);
    await app.press("设置");
    await app.waitFor("id:app-settings");
    await app.press("深色");
    await app.waitUntil(() => app.storage().appearance === "dark");
    await app.waitUntil(() => app.viewStyle("id:agent-roster")?.backgroundColor === "#202023ff");
    await app.press("大字号");
    await app.waitUntil(() => app.storage().chatFontSize === "19");
    await app.press("排队发送");
    await app.waitUntil(() => app.storage().chatSendMode === "queue");
    await app.press("快捷键");
    await app.waitFor("打开首个搜索结果");
    await app.press("关于");
    await app.waitFor("Tidepool · 水族馆");
    await app.press("本机引擎");
    await app.waitFor("添加自定义 ACP 引擎");
    await app.press("用量");
    await app.waitFor("近 7 天");
    await app.press("关闭应用设置");
    await app.press("收起侧栏");
    await app.press("设置");
    await app.waitFor("id:app-settings");
    expect(app.shows("管理当前助手 ›")).toBe(false);
    await app.press("关闭应用设置");
    await app.press("id:avatar");
    await app.waitFor("id:task-panel");
    await app.press("id:engine-settings");
    await app.waitFor("id:engine-dialog");
    const next = await open("./App.tsx", { platform: "macos", width: 1000, height: 780, colorScheme: "light", storage: app.storage(), reducedMotion: true });
    await next.waitFor("id:agent-roster");
    await next.waitUntil(() => next.viewStyle("id:agent-roster")?.backgroundColor === "#202023ff");
    await next.press("设置");
    await next.waitFor("id:app-settings");
    await next.waitUntil(() => next.viewStyle("id:chat-mode-queue")?.backgroundColor === "#303034ff");
    await next.press("立即引导");
    await next.waitUntil(() => next.storage().chatSendMode === "steer");
    expect(next.storage().appearance).toBe("dark");
    expect(next.storage().chatFontSize).toBe("19");
    await next.waitUntil(() => next.viewStyle("id:chat-font-19")?.backgroundColor === "#303034ff");
  });
}
