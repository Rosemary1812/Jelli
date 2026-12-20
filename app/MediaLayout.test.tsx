import { expect, open, test } from "nsh/test";

for (const colorScheme of ["light", "dark"] as const) {
  test(`media errors and gallery remain usable in narrow ${colorScheme} windows`, async () => {
    const app = await open("./MediaLayoutPreview.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 360, height: 820, colorScheme });
    await app.waitFor("图片无法读取，可打开文件检查");
    expect(app.enabled("预览 missing-image.png")).toBe(false);
    expect(app.viewStyle("id:media-long-name")?.backgroundColor).toBe(colorScheme === "dark" ? "#242428ff" : "#ffffffff");
    await app.rightClick("id:media-long-name");
    expect(app.menu()?.map(item => item.label)).toEqual(["打开文件", "在访达中显示"]);
    await app.closeMenu();
    await app.press("预览 sample.gif");
    await app.waitFor("关闭图库");
    await app.press("下一张");
    await app.press("下一张");
    await app.waitFor("图片无法读取");
    await app.press("关闭图库");
    await app.setViewport(900, 820);
    await app.press("预览 sample.png");
    await app.waitFor("关闭图库");
    await app.press("关闭图库");
  });
}
