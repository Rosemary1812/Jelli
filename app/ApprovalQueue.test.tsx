import { expect, open, test } from "nsh/test";

// Run with tests/approval_queue.py. Both synthetic requests are pending before the window opens.
async function exercise(version: "before" | "after" | "session" | "restricted") {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  const capture = async (step: string) => {
    await app.wait(350);
    await app.window("main").screenshot(`.local/approval-${version}-${step}.png`);
  };
  const deny = "text:/^(拒绝|Deny)$/";
  const allow = version === "before" ? "text:/^(仅批准本次|Allow once)$/" : "text:/^(允许一次|Allow once)$/";
  await app.waitFor(deny + " >> nth=0");
  if (version !== "before") {
    await app.waitFor("text:git status");
    expect(app.shows("text:git diff --stat")).toBe(false);
    expect(app.count(deny)).toBe(1);
    await app.waitFor("text:1 / 2");
    await app.waitFor("id:approval-options");
    await capture("first");
    await app.press("id:approval-options");
    await app.waitFor("id:approval-session");
    await capture("menu");
    if (version === "session") {
      await app.press("id:approval-session");
    } else {
      await app.keyboard.press("escape");
      await app.waitUntil(() => !app.shows("id:approval-session"));
      await app.press(deny);
    }
    await app.waitFor("text:git diff --stat");
    expect(app.shows("text:git status")).toBe(false);
    await app.waitFor("text:2 / 2");
    expect(app.shows("id:approval-options")).toBe(false);
  } else {
    await capture("first");
    await app.press(deny + " >> nth=0");
    await app.waitUntil(() => !app.shows("text:/git status/"));
  }
  if (version === "restricted") {
    await app.waitFor("text:/demo-production/");
    expect(app.shows(allow)).toBe(false);
    await capture("next");
    await app.press(deny);
    await app.waitUntil(() => !app.shows(deny));
    await capture("done");
    return;
  }
  await app.waitFor(allow);
  await capture("next");
  await app.press(allow);
  await app.waitUntil(() => !app.shows(allow));
  await capture("done");
}

test("approval queue before", async () => { await exercise("before"); });
test("approval queue after", async () => { await exercise("after"); });
test("approval queue session", async () => { await exercise("session"); });
test("approval queue restricted", async () => { await exercise("restricted"); });
