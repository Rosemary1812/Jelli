import { expect, open, test } from "nsh/test";
import { createSimulation } from "./simulation";
import { connectionError } from "./TelegramSettings";

test("the connection panel distinguishes network and token errors without disclosing request details", () => {
  const fake = "https://api.telegram.org/bot123:fake/getMe";
  const network = connectionError(new Error("无法连接 Telegram，请检查网络和系统代理 " + fake));
  const invalid = connectionError("Telegram 令牌无效或已撤销");
  expect(network === invalid).toBe(false);
  expect(network.includes("123:fake")).toBe(false);
  expect(connectionError(fake).includes("123:fake")).toBe(false);
});

test("bot setup and topic failures remain actionable after redaction", () => {
  const messages = [
    "Telegram 未确认机器人设置，请稍后重试",
    "Telegram 话题或按钮设置未生效，请检查机器人设置后重试",
    "Telegram 话题已关闭或不存在",
    "无法启动 Telegram，请断开后重新连接",
  ];
  const fallback = connectionError("unknown");
  for (const message of messages) {
    const shown = connectionError(new Error(message + " private-request-details"));
    expect(shown === fallback).toBe(false);
    expect(shown.includes("private-request-details")).toBe(false);
  }
});

test("a stale or unpaired topic cannot resume another session", async () => {
  const client = createSimulation("Telegram");
  expect(await client.telegramConnect("demo").then(() => true, () => false)).toBe(false);
  await client.telegramSetEnabled(true);
  await client.telegramConnect("demo");
  const { topics } = JSON.parse(await client.telegramStatus());
  const resume = (id: string) => client.telegramResume(topics[1].agentId, id).then(() => true, () => false);
  expect(await resume(topics[0].sessionId)).toBe(false);
  expect(await resume(topics[1].sessionId)).toBe(true);
  await client.telegramDisconnect();
  expect(await resume(topics[1].sessionId)).toBe(false);
});

for (const language of ["zh-CN", "en"]) {
  test(`Telegram · ${language}: pair, review topics, resume, revoke and clear input`, async () => {
    const zh = language === "zh-CN";
    const app = await open("./Harness.tsx", {
      platform: "macos", width: 1000, height: 780, colorScheme: zh ? "light" : "dark",
      localeSettings: { languages: [language] }, reducedMotion: true, storage: { "harness.scene": "Telegram" },
    });
    await app.waitFor("id:avatar");
    if (!zh) {
      // Windows uses the manifest size for the first frame.
      await app.setViewport(560, 520);
      await app.waitFor("Agents");
      await app.press("Agents");
    }
    await app.press(zh ? "设置" : "Settings");
    expect(app.shows("id:settings-tab-telegram")).toBe(false);
    await app.press("id:settings-tab-experiments");
    await app.waitFor(zh ? "开启 Telegram" : "Enable Telegram");
    await app.press("id:telegram-switch");
    await app.waitFor("id:settings-tab-telegram");
    await app.press("id:settings-tab-telegram");
    await app.waitFor("id:telegram-token");
    const checkAccessNotice = () => {
      expect(app.shows(zh ? "text:/沿用电脑上的权限/" : "text:/desktop permissions/")).toBe(true);
      expect(app.shows(zh ? "text:/配对账号可直接审批/" : "text:/same approvals/")).toBe(true);
      expect(app.shows(zh ? "text:/审批详情会经过 Telegram 云端/" : "text:/approval details pass through Telegram/")).toBe(true);
    };
    checkAccessNotice();
    expect(app.enabled("id:telegram-connect")).toBe(false);
    await app.type("id:telegram-token", "not-a-real-token");
    await app.press("id:telegram-connect");
    await app.waitFor("id:telegram-retry");
    expect(app.value("id:telegram-token")).toBe("");
    expect(JSON.stringify(app.storage()).includes("not-a-real-token")).toBe(false);
    await app.type("id:telegram-token", "demo");
    await app.press("id:telegram-connect");
    await app.waitFor("id:telegram-code");
    checkAccessNotice();
    await app.press("id:telegram-refresh");
    await app.waitFor("id:telegram-resume-demo-helper");
    await app.press("id:telegram-resume-demo-helper");
    await app.waitFor(zh ? "独立话题" : "Separate topic");
    await app.press("id:settings-tab-experiments");
    await app.press("id:channel-switch");
    await app.waitFor(zh ? "关闭请示频道" : "Disable requests");
    await app.press("id:telegram-switch");
    await app.waitFor("id:settings-tab-telegram", { state: "gone" });
    expect(app.shows(zh ? "关闭请示频道" : "Disable requests")).toBe(true);
    await app.press("id:telegram-switch");
    await app.waitFor("id:settings-tab-telegram");
    await app.press("id:channel-switch");
    await app.waitFor(zh ? "开启请示频道" : "Enable requests");
    await app.press("id:settings-tab-telegram");
    await app.waitFor(zh ? "已配对" : "Paired");
    await app.press("id:telegram-disconnect");
    await app.press("id:telegram-cancel");
    expect(app.shows("id:telegram-state")).toBe(true);
    await app.press("id:telegram-disconnect");
    await app.press("id:telegram-confirm");
    await app.waitFor("id:telegram-token");
    expect(app.value("id:telegram-token")).toBe("");
    await app.type("id:telegram-token", "unsent");
    await app.press("id:settings-tab-general");
    await app.press("id:settings-tab-telegram");
    await app.waitFor("id:telegram-token");
    expect(app.value("id:telegram-token")).toBe("");
  }, 45000);
}
