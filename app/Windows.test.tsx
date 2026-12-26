import { expect, open, test } from "nsh/test";
import { readFileGroup } from "./media-data";

// scripts/windows.py ui-test maps Codex to a local executable for discovery only.
test("Windows discovers a local program in an isolated workspace", async () => {
  const app = await open("./App.tsx", { platform: "windows", width: 1000, height: 780,
    colorScheme: "dark", reducedMotion: true, localeSettings: { languages: ["zh-CN"] } });
  await app.waitFor("id:choose-codex", { timeout: 30000 });
  await app.waitUntil(() => app.enabled("id:rescan"));
  expect(app.shows("text:/在本机找到 [0-9]+ 个 Agent/")).toBe(true);
  await app.window("main").screenshot(".local/windows-dark.png");
  await app.setViewport(640, 780);
  await app.window("main").screenshot(".local/windows-compact.png");
  await app.press("id:toggle-all");
  expect(app.enabled("id:connect-agent")).toBe(false);
  await app.press("id:choose-codex");
  await app.waitFor("连接 Codex");
  await app.press("id:rescan");
  await app.waitUntil(() => app.enabled("id:rescan"));
  expect(app.shows("连接 Codex")).toBe(true);
}, 60000);

test("Windows attachment records accept drive paths but reject drive-relative names", () => {
  const paths = ["C:\\资料\\文 档.txt", "D:/files/x.png", "\\\\?\\C:\\a.txt", "C:relative", "https://example.org/a"];
  const group = readFileGroup(JSON.stringify({ files: paths.map(path => ({
    path, name: "test", id: path, kind: "file", size: 42,
  })) }));
  expect(group.files.map(file => file.path)).toEqual(paths.slice(0, 3));
  expect(group.damaged).toBe(2);
});
