import { expect, open, test } from "nsh/test";

test("live workspace: activity and library navigation", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:avatar");
  await app.screenshot(".local/verification-evidence/live-before.png");
  await app.press("id:avatar");
  await app.waitFor("id:agent-activity");
  expect(app.shows("关闭事项面板")).toBe(true);
  await app.screenshot(".local/verification-evidence/live-activity.png");
  await app.press("资料库");
  await app.waitUntil(() => !app.shows("id:agent-activity"));
  await app.screenshot(".local/verification-evidence/live-library.png");
  await app.press("活动");
  await app.waitFor("id:agent-activity");
  await app.press("关闭事项面板");
  await app.waitUntil(() => !app.shows("id:task-panel"));
  expect(app.shows("id:avatar")).toBe(true);
});

test("live workspace: sidebar and search navigation", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:avatar");
  await app.press("收起侧栏");
  expect(app.shows("展开侧栏")).toBe(true);
  await app.press("搜索 Agent");
  await app.waitFor("id:agent-search-input");
  await app.type("id:agent-search-input", "tidepool-verification-no-match-9f2c");
  await app.waitFor("没有找到匹配的 Agent");
  await app.press("关闭搜索");
  await app.waitUntil(() => !app.shows("id:agent-search"));
  await app.press("展开侧栏");
  expect(app.shows("收起侧栏")).toBe(true);
});
