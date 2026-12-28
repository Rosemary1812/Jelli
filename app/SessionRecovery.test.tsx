import { expect, open, test } from "nsh/test";
import { sessionProblem } from "./session-problem";

test("session errors explain the cause without claiming delivery", () => {
  expect(sessionProblem("thread fixture already has an active writer").kind).toBe("writer");
  expect(sessionProblem('OpenAI API error (401): {"code":"invalid_api_key"}').kind).toBe("apiKey");
  expect(sessionProblem("401 Unauthorized: Incorrect API key provided").kind).toBe("apiKey");
  expect(sessionProblem("请在设置中填写 OpenAI API Key").kind).toBe("apiKey");
  expect(sessionProblem("401 Unauthorized").kind).toBe("login");
  expect(sessionProblem("ENETUNREACH").kind).toBe("network");
  expect(sessionProblem("request timed out").kind).toBe("timeout");
  expect(sessionProblem("unexpected tool error").kind).toBe("execution");
});

// Run via tests/session_recovery_ui.py with the isolated Codex peer.
test("automatic recovery keeps the original thread and the draft", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 950, height: 610, reducedMotion: true });
  await app.waitFor("id:cancel-writer-wait");
  await app.type("id:composer", "保留草稿");
  await app.waitUntil(() => !app.shows("id:reconnect"), { timeout: 15000 });
  expect(app.value("id:composer")).toBe("保留草稿");
  expect(app.shows("id:retry-blocked")).toBe(true);
}, 45000);

test("only a failed reconnect offers a branch and neither operation resends", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 950, height: 610, reducedMotion: true });
  await app.waitFor("id:reconnect");
  await app.waitFor("会话被占用");
  expect(app.shows("id:fresh-session")).toBe(false);
  expect(app.shows("id:fork-session")).toBe(false);
  await app.type("id:composer", "保留草稿");
  await app.press("id:cancel-writer-wait");
  await app.waitUntil(() => !app.shows("id:cancel-writer-wait"));
  await app.press("id:reconnect");
  await app.waitFor("原会话仍被占用");
  expect(app.shows("id:fresh-session")).toBe(false);
  await app.press("id:fork-session");
  await app.waitUntil(() => !app.shows("id:reconnect"));
  expect(app.value("id:composer")).toBe("保留草稿");
  expect(app.shows("id:retry-blocked")).toBe(true);
}, 45000);

test("cancelled waiting survives navigation and a new conflict on the same thread can recover", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 950, height: 610, reducedMotion: true });
  await app.waitFor("id:cancel-writer-wait");
  await app.press("id:cancel-writer-wait");
  await app.waitFor("id:cancel-writer-wait", { state: "gone" });
  await app.type("id:composer", "保留草稿");
  await app.press("id:agent-Other");
  await app.waitFor("id:reconnect", { state: "gone" });
  await app.press("id:agent-Fixture");
  await app.waitFor("id:reconnect");
  await app.wait(3000);
  expect(app.shows("id:cancel-writer-wait")).toBe(false);
  expect(app.shows("id:reconnect")).toBe(true);
  await app.press("id:retry-blocked");
  await app.waitFor("id:cancel-writer-wait", { timeout: 12000 });
  await app.waitUntil(() => !app.shows("id:reconnect"), { timeout: 15000 });
  expect(app.value("id:composer")).toBe("保留草稿");
  expect(app.shows("id:retry-blocked")).toBe(true);
}, 45000);
