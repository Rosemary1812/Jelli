import { expect, open, test } from "nsh/test";

// scripts/windows.py launches a fresh host and daemon with the same live-test home.
test("Windows restores the conversation and unsent draft after a cold restart", async () => {
  const app = await open("./App.tsx", { platform: "windows", width: 1000, height: 780,
    colorScheme: "dark", reducedMotion: true, localeSettings: { languages: ["zh-CN"] } });
  await app.waitFor("id:composer", { timeout: 30000 });
  await app.waitFor("text:/^水母已就绪$/");
  expect(app.value("id:composer")).toBe("重开后保留这条草稿");
  await app.window("main").screenshot(".local/windows-restored.png");
}, 60000);
