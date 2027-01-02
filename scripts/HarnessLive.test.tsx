import { expect, open, test } from "nsh/test";
import options from "./live-options.json";

for (const colorScheme of ["light", "dark"] as const) {
  test(options.scene + " · " + colorScheme, async () => {
    const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780,
      colorScheme, reducedMotion: true, localeSettings: { languages: ["zh-CN"] } });
    await app.waitFor("id:avatar");
    if (options.scene === "实验性功能" || options.scene === "Telegram") {
      await app.press("设置");
      await app.waitFor("id:settings-tab-experiments");
      expect(app.shows("id:settings-tab-telegram")).toBe(false);
      await app.press("id:settings-tab-experiments");
      await app.waitFor("开启 Telegram");
      expect(app.shows("开启请示频道")).toBe(true);
      if (options.scene === "Telegram") {
        await app.press("id:telegram-switch");
        await app.waitFor("id:settings-tab-telegram");
        await app.press("id:settings-tab-telegram");
      }
    }
    await app.waitFor(options.selector, { timeout: 12000 });
    if (options.scene === "正在等待") {
      // The transcript must scroll behind the swimmer, past its center.
      const list = app.layout("id:messages")!;
      const avatar = app.layout("id:waiting-avatar")!;
      expect(list.y + list.height > avatar.y + avatar.height / 2).toBe(true);
    }
    if (options.scene === "定时任务") {
      await app.press("id:avatar");
      await app.waitFor("暂停 每日新闻");
      await app.press("查看定时任务 每日新闻");
      await app.waitFor("id:routine-detail >> 任务指令");
    }
    if (options.scene === "事项记录") {
      await app.clear("id:composer");
      await app.type("id:composer", "主聊天草稿");
      await app.press(options.selector);
      await app.waitFor("id:task-detail >> 水温汇总.pdf");
      await app.waitFor("id:task-detail >> text:/18.6/");
      await app.waitFor("id:task-followup-input");
      const pane = app.layout("id:task-detail")!;
      const input = app.layout("id:task-followup-input")!;
      expect(pane.x > 500 && input.x + input.width <= pane.x).toBe(true);
      expect(app.shows("id:task-detail >> text:/阿青/")).toBe(false);
    }
    if (options.scene === "事项进度") {
      const activity = "id:activity-task-" + options.selector.slice("id:task-card-".length);
      await app.press("id:avatar");
      await app.waitFor(activity);
      await app.press(activity);
      await app.waitFor("id:task-detail >> text:/用户未授权/");
      await app.waitFor("id:messages >> " + options.selector);
      expect(app.shows("id:task-detail >> text:/我先检查/")).toBe(false);
      expect(app.shows("id:task-detail >> 附件")).toBe(false);
      await app.press("id:task-detail-close");
      await app.waitFor("id:task-detail", { state: "gone" });
      await app.waitFor(activity);
      await app.press("关闭助手面板");
      await app.waitFor("id:task-panel", { state: "gone" });
      await app.press(options.selector);
      await app.waitFor("id:task-detail >> text:/配置未成功/");
    }
    if (options.output) await app.window("main").screenshot(options.output + "-" + colorScheme + ".png");
    if (options.scene === "Telegram") {
      expect(app.enabled("id:telegram-connect")).toBe(false);
      expect(app.shows("id:telegram-disconnect")).toBe(false);
      // Invalid syntax is rejected locally, before any request to Telegram.
      const invalid = "invalid-telegram-ui-probe";
      await app.type("id:telegram-token", invalid);
      await app.waitUntil(() => app.enabled("id:telegram-connect"));
      await app.press("id:telegram-connect");
      await app.waitFor("Telegram 令牌无效或已撤销");
      expect(app.value("id:telegram-token")).toBe("");
      expect(JSON.stringify(app.storage()).includes(invalid)).toBe(false);
      await app.press("id:telegram-retry");
      await app.waitFor("id:telegram-retry", { state: "gone" });
      expect(app.shows("id:telegram-disconnect")).toBe(false);
      // Both themes use the same workspace.
      await app.press("id:settings-tab-experiments");
      await app.waitFor("关闭 Telegram");
      await app.press("id:telegram-switch");
      await app.waitFor("id:settings-tab-telegram", { state: "gone" });
      expect(app.shows("开启请示频道")).toBe(true);
    }
    if (options.scene === "审批断线") {
      await app.waitFor("id:reconnect", { state: "gone", timeout: 12000 });
      await app.waitFor("允许一次");
    }
    if (options.creation) {
      const { study, writing, event } = options.creation;
      await app.waitFor(`id:created-agent-${study} >> 复习助手`);
      await app.waitFor(`id:created-agent-${writing} >> 写作助手`);
      expect(app.shows(`id:message-${event}`)).toBe(false);
      expect(app.shows(`id:created-agent-${event}`)).toBe(false);
      await app.press(`id:created-agent-${study}`);
      await app.waitFor("给复习助手发消息");
      await app.press("id:agent-小满");
      await app.waitFor(`id:created-agent-${writing}`);
      await app.press(`id:created-agent-${writing}`);
      await app.waitFor("给写作助手发消息");
      // Leave the conversation on the original agent for the other theme.
      await app.press("id:agent-小满");
      await app.waitFor(`id:created-agent-${study}`);
    }
    // Both hosts use the same isolated daemon. Only advance the last one.
    if (options.scene === "三个审批" && colorScheme === "dark") {
      await app.press("允许一次");
      await app.waitFor("text:2 / 3");
    }
    if (options.scene === "事项记录") {
      await app.press("id:task-request");
      await app.waitFor("id:task-detail >> text:/按站点计算平均水温/");
      await app.press("id:task-request");
      if (colorScheme === "dark") {
        await app.type("id:task-followup-input", "再核对北岸");
        await app.press("id:task-followup-send");
        await app.waitFor("id:task-detail >> text:/收到，已记录你的要求/", { timeout: 8000 });
        await app.waitFor("id:task-detail >> 全部版本的附件");
        await app.waitFor("id:task-detail >> 水温汇总.pdf");
        expect(app.shows("id:task-history-content")).toBe(false);
        await app.press("id:task-history");
        await app.waitFor("id:task-history-content >> text:/按站点计算平均水温/");
        await app.waitFor("id:task-history-content >> text:/18.6/");
        await app.press("id:task-history");
        await app.waitFor("id:task-history-content", { state: "gone" });
      }
      await app.press("id:task-detail-close");
      await app.waitFor("id:task-detail", { state: "gone" });
      expect(app.value("id:composer")).toBe("主聊天草稿");
    }
  });
}
