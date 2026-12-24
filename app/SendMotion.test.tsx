import { expect, open, test } from "nsh/test";

// tests/steering-ui.py supplies an active conversation and checks the order at the peer.
test("a multiline send leaves the composer ready for consecutive Return submissions", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 940, height: 620, reducedMotion: false });
  await app.waitFor("id:stop");
  await app.waitFor("id:waiting-swim");
  await app.paste("id:composer", { text: "周末去海边\n帮我查一下天气" });
  await app.press("id:send");
  await app.waitUntil(() => app.value("id:composer") === "");
  for (const line of ["还有潮汐", "谢谢"]) {
    await app.type("id:composer", line);
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.value("id:composer") === "");
  }
  await app.waitFor("谢谢");
  expect(app.shows("还有潮汐")).toBe(true);
});
