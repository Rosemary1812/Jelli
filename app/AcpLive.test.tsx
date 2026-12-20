import { expect, open, test } from "nsh/test";

// Run against an isolated preview daemon with signed-in Devin and Claude CLIs.
test("choose Devin, approve a workspace tool and receive a delegated Claude reply", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780 });
  await app.waitFor("id:agent-小满");
  await app.press("id:avatar");
  await app.press("id:engine-settings");
  await app.press("id:engine-choice-devin");
  await app.press("id:engine-apply");
  await app.waitUntil(() => !app.shows("id:engine-dialog"));
  await app.press("关闭事项面板");
  await app.type("id:composer", "请调用 tidepool 的 agent_list 工具列出工作空间成员，最后单独回复 SPORE_OK。");
  await app.press("id:send");
  await app.waitFor("仅批准本次", { timeout: 150000 });
  expect(app.texts().some(t => t.includes("mcp__tidepool__agent_list"))).toBe(true);
  await app.press("仅批准本次");
  await app.waitUntil(() => app.texts().some(t => t.trim().endsWith("SPORE_OK")), { timeout: 150000 });

  await app.type("id:composer", "创建一个 Claude 内核的 Agent，名字是松露，职责是核验。委派它只回复 SPORE_WORKER_OK。收到报告后用审阅工具接受事项，然后单独回复 WORKER_REVIEWED。");
  await app.press("id:send");
  let received = false;
  for (let attempt = 0; attempt < 240 && !received; attempt++) {
    if (app.shows("仅批准本次")) {
      const allowed = app.texts().some(t => t.startsWith("ACP 工具授权") && /mcp__tidepool__(agent_list|agent_create|task_start|task_read|task_review)"/.test(t));
      await app.press(allowed ? "仅批准本次" : "拒绝");
    }
    received = app.texts().some(t => t.trim() === "WORKER_REVIEWED");
    if (!received) await new Promise(resolve => setTimeout(resolve, 1000));
  }
  expect(received).toBe(true);
  await app.press("id:agent-松露");
  await app.waitFor("SPORE_WORKER_OK");
}, 600000);
