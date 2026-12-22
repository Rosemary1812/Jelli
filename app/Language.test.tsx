import { expect, open, test } from "nsh/test";
import { language, localizeError, systemLanguage, t } from "./i18n";

test("prefer supported languages and preserve missing translations and diagnostics", () => {
  expect(systemLanguage(["fr-FR", "en-GB", "zh-Hans"])).toBe("en");
  expect(systemLanguage(["zh-Hans-CN", "en"])).toBe("zh-CN");
  expect(systemLanguage(["fr-FR"])).toBe("zh-CN");
  language.set("en");
  expect(t("尚未翻译")).toBe("尚未翻译");
  expect(localizeError("Error: Agent 未连接")).toBe("Agent is offline");
  expect(localizeError("engine: 未知诊断")).toBe("engine: 未知诊断");
  language.set("system");
});

test("switch immediately, reopen with a manual choice and return to system", async () => {
  const options = { platform: "macos" as const, localeSettings: { languages: ["en-GB"] }, width: 1000, height: 720, reducedMotion: true };
  const app = await open("./App.tsx", options);
  await app.waitFor("Settings");
  await app.press("Settings");
  await app.waitFor("Language");
  await app.press("id:language");
  await app.press("简体中文");
  await app.waitFor("关闭应用设置");
  await app.waitUntil(() => app.storage().uiLanguage === "zh-CN");
  const next = await open("./App.tsx", { ...options, storage: app.storage() });
  await next.waitFor("设置");
  await next.press("设置");
  await next.waitFor("界面语言");
  await next.press("id:language");
  await next.press("跟随系统");
  await next.waitFor("Close settings");
  await next.waitUntil(() => next.storage().uiLanguage === "system");
  await next.press("Shortcuts");
  expect(next.shows("打开选中结果")).toBe(false);
  await next.waitFor("Open selected result");
  await next.press("Close settings");
  await next.waitFor("Search workspace");
  await next.waitFor("Attach files");
  const changed = await open("./App.tsx", {
    ...options, localeSettings: { languages: ["zh-CN"] }, storage: next.storage(),
  });
  await changed.waitFor("搜索工作区");
});
