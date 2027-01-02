import { expect, open, test } from "nsh/test";

test("open web links from agent replies and report failures", async () => {
  const openedFiles: string[] = [];
  let failFile = false;
  const app = await open("./ChatLinksNativePreview.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, modules: { "jelli/native": { "Jelli.openLocalLink": (path: string) => { if (failFile) throw new Error("missing"); openedFiles.push(path); } } } });
  await app.drag("text:Source >> nth=0", { x: 120, y: 0 });
  expect(app.openedUrls()).toEqual([]);
  await app.press("Source");
  await app.press("text:http://example.org/plain");
  expect(app.openedUrls()).toEqual(["https://example.com/path?q=1#part", "http://example.org/plain"]);
  await app.press("Local");
  expect(openedFiles).toEqual(["file:///tmp/jelli-missing-2dd61bf2-%E4%B8%AD%E6%96%87%20report.md"]);
  await app.press("Absolute");
  expect(openedFiles[1]).toEqual("/tmp/中文 资料/index.md");
  failFile = true;
  await app.press("Local");
  await app.waitFor("无法打开本地文件，请检查文件是否存在及默认应用");
  await app.press("Forbidden");
  await app.waitFor("仅支持打开网页链接和本地文件");
  await app.press("Task result");
  expect(app.openedUrls()).toEqual(["https://example.com/path?q=1#part", "http://example.org/plain", "https://example.com/task"]);
  await app.failOpenUrls("https://example.com/*");
  await app.press("Source");
  await app.waitFor("无法打开链接，请检查默认浏览器或复制网址重试");
});
