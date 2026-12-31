import { open, test } from "nsh/test";

test("a rejected native file request reports failure in the macOS host", async () => {
  const app = await open("./ChatLinksNativePreview.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] } });
  await app.press("Local");
  await app.waitFor("无法打开本地文件，请检查文件是否存在及默认应用");
});
