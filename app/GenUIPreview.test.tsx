import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] satisfies ("light" | "dark")[]) {
  test(`${appearance}: page retains title and stays open after submission status update`, async () => {
    const app = await open("./GenUIPreview.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 390, height: 800, colorScheme: appearance });
    await app.press("切换窄宽");
    await app.press("id:ui-open-visual-preview");
    await app.waitFor("id:ui-web-visual-preview");
    expect(app.shows("旅行预算与住宿安排：确认人数、日期、房型以及每位参与者的费用分摊")).toBe(true);
    await app.press("submitted");
    await app.waitFor("已发送给原 Agent，请在聊天中查看回复。此版本不能重复提交。");
    expect(app.shows("id:ui-web-visual-preview")).toBe(true);
    await app.press("id:ui-open-visual-preview");
    await app.waitUntil(() => !app.shows("id:ui-web-visual-preview"));
    await app.press("error");
    await app.press("id:ui-open-visual-preview");
    await app.waitFor("页面脚本错误：Script error.", { timeout: 20000 });
    await app.press("unsupported");
    await app.waitFor("此版本的交互页面暂不支持，请查看聊天摘要。");
    expect(app.shows("id:ui-web-visual-preview")).toBe(false);
  });
}
