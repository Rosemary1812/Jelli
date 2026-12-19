import { expect, open, test } from "nsh/test";
import { parseFiles } from "./media-data";
test("presentation decoder rejects invalid persisted content", () => {
  expect(() => parseFiles('{"files":[{"path":"https://example.com"}]}')).toThrow();
  expect(() => parseFiles('{"files":null}')).toThrow();
});
test("persisted image opens a gallery and supports zoom and dismissal", async () => {
  const app = await open("./MediaPreview.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 760, height: 820 });
  await app.waitFor("预览 sample.gif");
  await app.press("预览 sample.gif");
  await app.waitFor("关闭图库");
  await app.press("放大");
  await app.press("缩小");
  await app.press("下一张");
  await app.press("上一张");
  await app.press("关闭图库");
  await app.waitUntil(() => !app.shows("关闭图库"));
  expect(app.shows("sample.gif")).toBe(true);
});
