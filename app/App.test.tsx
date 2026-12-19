import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] satisfies ("light" | "dark")[]) {
  test(`${appearance}: quote drafts, dismissal, profile and settings`, async () => {
    const app = await open("./App.tsx", { platform: "macos", width: appearance === "light" ? 1000 : 480, height: 780, colorScheme: appearance, reducedMotion: true });
    await app.waitFor("id:reply-assistant-17");
    expect(app.shows("id:reply-user-17")).toBe(false);
    await app.clear("id:composer");
    await app.type("id:composer", "主聊天草稿");
    await app.waitFor("先看第二项。");
    await app.press("id:quote-quoted-followup");
    await app.waitFor("id:reply-panel");
    await app.clear("id:reply-input");
    await app.type("id:reply-input", "独立引用草稿");
    await app.compose("id:reply-input", "中文候选");
    await app.compose("id:reply-input", "");
    expect(app.value("id:reply-input")).toBe("独立引用草稿");
    await app.keyboard.press("shift+enter");
    expect(app.value("id:reply-input")).toBe("独立引用草稿\n");
    expect(app.value("id:composer")).toBe("主聊天草稿");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:reply-panel"));
    await app.press("id:reply-assistant-17");
    expect(app.value("id:reply-input")).toBe("独立引用草稿\n");
    await app.press("关闭引用回复");
    await app.press("id:avatar");
    await app.waitFor("id:task-panel");
    await app.waitFor("id:agent-library");
    await app.waitFor("id:routines-section >> 定时任务");
    await app.waitFor("id:routines-empty >> text:/在聊天里安排定时任务/");
    expect(app.shows("「每天早上九点提醒我喝水」")).toBe(false);
    expect(app.shows("活动")).toBe(false);
    expect(app.shows("id:task-panel >> 整理项目进展 7")).toBe(false);
    await app.press("关闭事项面板");
    await app.press("id:task-card-task-6");
    expect(app.shows("UI_FIXTURE_TRACE: this is fixture output, not an engine execution.")).toBe(false);
    await app.press("查看执行记录 ›");
    expect(app.shows("UI_FIXTURE_TRACE: this is fixture output, not an engine execution.")).toBe(true);
    await app.press("关闭事项面板");
    await app.press("id:avatar");
    await app.waitFor("id:agent-library");
    expect(app.shows("Pi 程序路径")).toBe(false);
    expect(app.shows("工作目录")).toBe(false);
    await app.press("id:engine-settings");
    await app.press("id:engine-manage");
    await app.waitFor("id:local-engine-list");
    await app.press("关闭应用设置");
    await app.waitFor("id:engine-apply");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:engine-dialog"));
    expect(app.shows("id:agent-library")).toBe(true);
    await app.press("关闭事项面板");
    await app.waitUntil(() => !app.shows("id:task-panel"));
    expect(app.value("id:composer")).toBe("主聊天草稿");
    if (appearance === "light") {
      await app.press("id:avatar");
      await app.press("id:agent-阿青");
      await app.waitFor("给阿青发消息");
      expect(app.shows("id:task-panel")).toBe(false);
      await app.press("id:avatar");
      await app.waitFor("id:agent-library");
      await app.press("关闭事项面板");
    }
  });
}
