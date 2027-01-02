import { expect, open, test } from "nsh/test";
import { scenes } from "./simulation";
import options from "./harness-options.json";
import type descriptions from "./scene-descriptions.json";

// Wait for the scene itself, not just the surrounding window or loading screen.
const ready: Record<keyof typeof descriptions, string> = {
  定时任务: "id:avatar",
  单个审批: "id:approval-card-approval-1", 三个审批: "text:1 / 3", 超长命令: "text:/站点-48/", 审批断线: "id:reconnect",
  实验性功能: "id:telegram-switch", Telegram: "id:telegram-token",
  会话: "id:message-answer", 创建助手: "id:created-agent-created-writing", 正在思考: "id:stop", 正在回复: "text:/已整理好/", 正在等待: "id:waiting-avatar",
  任务委派: "id:task-card-demo-task >> 需要你确认", 执行中: "id:task-card-demo-task >> 正在处理", 已完成: "id:task-card-demo-task >> 已完成", 事项进度: "id:task-card-demo-task", 事项记录: "id:task-card-demo-task >> 已完成",
  执行失败: "id:task-card-demo-task >> 执行失败", 已停止: "id:task-card-demo-task >> 已停止", 文件: "水温汇总.pdf", 交互页面: "id:ui-open-demo-page",
  请示频道: "id:channel-entry", 会话恢复: "id:cancel-writer-wait", 跨会话审批: "id:corner-pending-demo-main", 消息重试: "id:retry-question",
};
const selected: string[] = options.selected;
for (const scene of scenes) {
  if (selected.length && !selected.includes(scene)) continue;
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${scene} · ${colorScheme}`, async () => {
      const app = await open("./Harness.tsx", { platform: "macos", width: 1000, height: 780, colorScheme,
        reducedMotion: true, localeSettings: { languages: ["zh-CN"] }, storage: { "harness.scene": scene } });
      await app.waitFor("id:avatar");
      if (scene === "实验性功能" || scene === "Telegram") {
        await app.press("设置");
        await app.waitFor("id:settings-tab-experiments");
        expect(app.shows("id:settings-tab-telegram")).toBe(false);
        await app.press("id:settings-tab-experiments");
        await app.waitFor("开启 Telegram");
        expect(app.shows("开启请示频道")).toBe(true);
        if (scene === "Telegram") {
          await app.press("id:telegram-switch");
          await app.waitFor("id:settings-tab-telegram");
          await app.press("id:settings-tab-telegram");
        }
      }
      await app.waitFor(ready[scene as keyof typeof ready]);
      if (scene === "定时任务") {
        await app.press("id:avatar");
        await app.waitFor("暂停 每日新闻");
        await app.press("查看定时任务 每日新闻");
        await app.waitFor("id:routine-detail >> 任务指令");
      }
      if (scene === "事项记录") {
        await app.press("id:task-card-demo-task");
        await app.waitFor("id:task-detail >> 水温汇总.pdf");
        await app.waitFor("id:task-followup-input");
        const pane = app.layout("id:task-detail")!;
        const input = app.layout("id:task-followup-input")!;
        expect(pane.x > 500 && pane.x + pane.width <= 1001).toBe(true);
        expect(input.x + input.width <= pane.x).toBe(true);
        expect(app.shows("id:task-detail >> text:/阿青/")).toBe(false);
      }
      if (scene === "事项进度") {
        await app.press("id:avatar");
        await app.press("id:activity-task-demo-task");
        await app.waitFor("id:task-detail >> text:/用户未授权/");
        await app.waitFor("id:messages >> id:task-card-demo-task");
        expect(app.shows("id:task-detail >> text:/我先检查/")).toBe(false);
        expect(app.shows("id:task-detail >> 附件")).toBe(false);
        expect(app.shows("id:task-history-content")).toBe(false);
      }
      if (options.output) await app.window("main").screenshot(`${options.output}/${scene}-${colorScheme}.png`);
      if (scene === "事项进度") {
        await app.press("id:task-full-result");
        await app.waitFor("id:task-detail >> text:/我先检查/");
        await app.press("id:task-full-result");
        await app.waitFor("id:task-detail >> text:/我先检查/", { state: "gone" });
      }
      if (scene === "会话恢复") {
        await app.press("id:cancel-writer-wait");
        await app.waitUntil(() => !app.shows("id:cancel-writer-wait"));
        await app.press("id:reconnect");
        await app.waitFor("id:fork-session");
      }
      if (scene === "创建助手") {
        expect(app.shows("id:created-agent-created-study >> 复习助手")).toBe(true);
        expect(app.shows("id:created-agent-created-study >> 打开对话")).toBe(true);
        expect(app.shows("id:created-agent-created-study >> ↗")).toBe(true);
        expect(app.shows("id:created-avatar-created-study")).toBe(true);
        expect(app.shows("id:message-event")).toBe(false);
        expect(app.shows("给小满发消息")).toBe(true);
        await app.press("id:created-agent-created-study");
        await app.waitFor("给复习助手发消息");
        await app.press("id:agent-小满");
        await app.waitFor("id:created-agent-created-writing");
        await app.press("id:created-agent-created-writing");
        await app.waitFor("给写作助手发消息");
      }
      if (scene === "三个审批") {
        await app.press("允许一次");
        await app.waitFor("id:approval-card-approval-2");
        expect(app.shows("text:2 / 3")).toBe(true);
      }
      if (scene === "事项记录") {
        const goal = "id:task-detail >> text:/按站点计算平均水温/";
        expect(app.shows(goal)).toBe(false);
        await app.press("id:task-request");
        await app.waitFor(goal);
        await app.press("id:task-request");
        await app.waitFor(goal, { state: "gone" });
        await app.press("id:task-history");
        await app.waitFor("id:task-history-content >> text:/18.6/");
        await app.press("id:task-detail-close");
        await app.press("id:task-card-demo-task");
        await app.waitFor("id:task-history");
        expect(app.shows("id:task-history-content")).toBe(false);
        await app.press("id:task-detail-close");
        await app.waitFor("id:task-detail", { state: "gone" });
        expect(app.shows("id:task-card-demo-task")).toBe(true);
      }
    });
  }
}
