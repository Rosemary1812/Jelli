import { expect, open, test } from "nsh/test";

for (const colorScheme of ["light", "dark"] satisfies ("light" | "dark")[]) {
  test(`${colorScheme}: only agent messages offer a reply`, async () => {
    const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 680, height: 780, colorScheme });
    await app.waitFor("id:reply-assistant-17");
    expect(app.shows("id:reply-user-17")).toBe(false);
    await app.press("id:reply-assistant-17");
    await app.waitFor("id:reply-panel");
    await app.press("返回主对话");
    await app.waitUntil(() => !app.shows("id:reply-panel"));
  });
}
