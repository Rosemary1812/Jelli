import { expect, open, test } from "nsh/test";

test("open web links from agent replies and report failures", async () => {
  const app = await open("./ChatLinksPreview.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] } });
  await app.drag("text:Source >> nth=0", { x: 120, y: 0 });
  expect(app.openedUrls()).toEqual([]);
  await app.press("Source");
  await app.press("text:http://example.org/plain");
  expect(app.openedUrls()).toEqual(["https://example.com/path?q=1#part", "http://example.org/plain"]);
  await app.press("Local");
  await app.waitFor("仅支持打开 HTTP 和 HTTPS 网页链接");
  await app.press("Task result");
  expect(app.openedUrls()).toEqual(["https://example.com/path?q=1#part", "http://example.org/plain", "https://example.com/task"]);
  await app.failOpenUrls("https://example.com/*");
  await app.press("Source");
  await app.waitFor("无法打开链接，请检查默认浏览器或复制网址重试");
});
