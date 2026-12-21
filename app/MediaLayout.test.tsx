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
    expect(app.menu()).toBe(null);
    await app.hover("预览 sample.gif");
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

test("document press opens the file and the image menu reveals its own path", async () => {
  const opened: [string, boolean][] = [];
  const files = [
    { id: "photo", kind: "image", name: "photo.png", path: "/example/photo.png", size: 1024 },
    { id: "doc", kind: "file", name: "report.pdf", path: "/example/report.pdf", size: 2048 },
  ];
  const app = await open("./MediaPreview.tsx", {
    platform: "macos", localeSettings: { languages: ["en"] }, width: 480, height: 780,
    modules: { "personal/native": {
      "Personal.snapshot": () => ({ messages: [{ content: [{ kind: "files", data: JSON.stringify({ files }) }] }] }),
      "Personal.openMedia": (path: string, reveal: boolean) => { opened.push([path, reveal]); },
    } },
  });
  await app.waitFor("Open report.pdf");
  await app.press("Open report.pdf");
  await app.waitFor("Preview unavailable");
  await app.rightClick("id:media-photo");
  await app.chooseMenuItem("Show in Finder");
  await app.waitUntil(() => opened.length === 2);
  expect(opened).toEqual([["/example/report.pdf", false], ["/example/photo.png", true]]);
});

for (const kind of ["audio", "video"] as const) {
  test(`${kind} card keeps both file actions at narrow and wide widths`, async () => {
    const opened: [string, boolean][] = [];
    const name = "项目会议的完整记录与演示文件." + (kind === "audio" ? "wav" : "mov");
    const file = { id: kind, kind, name, path: "/example/" + name, size: 22528 };
    const app = await open("./MediaPreview.tsx", {
      platform: "macos", localeSettings: { languages: ["en"] }, width: 340, height: 560,
      colorScheme: kind === "audio" ? "dark" : "light",
      modules: { "personal/native": {
        "Personal.snapshot": () => ({ messages: [{ content: [{ kind: "files", data: JSON.stringify({ files: [file] }) }] }] }),
        "Personal.openMedia": (path: string, reveal: boolean) => { opened.push([path, reveal]); },
      } },
    });
    await app.waitFor(name);
    await app.press("Open file");
    await app.setViewport(780, 560);
    await app.press("Show in Finder");
    await app.waitUntil(() => opened.length === 2);
    expect(opened).toEqual([[file.path, false], [file.path, true]]);
    expect(app.shows("Play " + kind)).toBe(kind === "audio");
  });
}
