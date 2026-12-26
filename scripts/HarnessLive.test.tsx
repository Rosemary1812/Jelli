import { expect, open, test } from "nsh/test";
import options from "./live-options.json";

for (const colorScheme of ["light", "dark"] as const) {
  test(options.scene + " · " + colorScheme, async () => {
    const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780,
      colorScheme, reducedMotion: true, localeSettings: { languages: ["zh-CN"] } });
    await app.waitFor("id:avatar");
    if (options.scene === "Telegram") {
      await app.press("设置");
      await app.press("id:settings-tab-telegram");
    }
    await app.waitFor(options.selector, { timeout: 12000 });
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
  });
}
