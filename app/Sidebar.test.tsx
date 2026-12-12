import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] satisfies ("light" | "dark")[]) {
  test(`${appearance}: compact sidebar, search and draft preservation`, async () => {
    const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780, colorScheme: appearance, reducedMotion: true });
    await app.waitFor("id:agent-阿青");
    await app.clear("id:composer");
    await app.type("id:composer", "保留搜索前的草稿");
    await app.press("收起侧栏");
    expect(app.shows("展开侧栏")).toBe(true);
    await app.press("搜索 Agent");
    await app.waitFor("id:agent-search-input");
    await app.type("id:agent-search-input", "相册");
    await app.waitFor("id:search-agent-阿青");
    expect(app.shows("id:search-agent-小满")).toBe(false);
    await app.keyboard.press("enter");
    await app.waitFor("给阿青发消息");
    expect(app.shows("id:agent-search")).toBe(false);
    await app.keyboard.press("mod+k");
    await app.waitFor("id:agent-search-input");
    expect(app.value("id:agent-search-input")).toBe("相册");
    await app.clear("id:agent-search-input");
    await app.type("id:agent-search-input", "不存在的名字");
    await app.waitFor("没有找到匹配的结果");
    await app.keyboard.press("escape");
    expect(app.shows("id:agent-search")).toBe(false);
    await app.press("id:agent-小满");
    await app.waitFor("给小满发消息");
    expect(app.value("id:composer")).toBe("保留搜索前的草稿");
    await app.press("展开侧栏");
    expect(app.shows("收起侧栏")).toBe(true);
    await app.keyboard.press("mod+k");
    await app.waitFor("id:agent-search-input");
    await app.clear("id:agent-search-input");
    await app.type("id:agent-search-input", "先看第二项");
    await app.waitFor("id:search-agent-小满");
    expect(app.shows("id:search-agent-阿青")).toBe(false);
    await app.press("关闭搜索");
  });
}
