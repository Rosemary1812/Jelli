import { open, test } from "nsh/test";

test("GenUI runs scripts but cannot read parent, storage, network or files in WKWebView", async () => {
  const app = await open("./GenUISecurity.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 680, height: 480 });
  await app.waitFor('{"parent":"blocked","storage":"blocked","network":"blocked","file":"blocked","rtc":"blocked","native":"undefined"}', { timeout: 20000 });
});
