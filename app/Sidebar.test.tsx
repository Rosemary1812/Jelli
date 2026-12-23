import { signal } from "nsh";
import { createSidePanels } from "./SidePanels";
import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] satisfies ("light" | "dark")[]) {
  test(`${appearance}: compact sidebar, search and draft preservation`, async () => {
    const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, colorScheme: appearance, reducedMotion: true });
    await app.waitFor("id:agent-阿青");
    expect(app.shows("我的 Agent")).toBe(false);
    expect(app.viewStyle("id:agent-roster")?.backgroundColor).toBe(appearance === "light" ? "#f7f7f7ff" : "#202020ff");
    const selected = appearance === "light" ? "#f2f1efff" : "#303034ff";
    expect(app.viewStyle("id:agent-小满")?.backgroundColor).toBe(selected);
    await app.hover("id:agent-阿青");
    await app.wait(300);
    expect(app.shows("id:agent-preview-阿青")).toBe(false);
    expect(app.viewStyle("id:agent-小满")?.backgroundColor).toBe(selected);
    await app.clear("id:composer");
    await app.type("id:composer", "保留搜索前的草稿");
    await app.press("收起侧栏");
    expect(app.shows("展开侧栏")).toBe(true);
    await app.hover("id:agent-小满");
    await app.wait(350);
    expect(app.shows("id:agent-preview-小满")).toBe(true);
    expect(app.shows("text:/^第 18 项已经整理好了。 - 保留主聊天/")).toBe(true);
    await app.hover("id:agent-阿青");
    expect(app.shows("id:agent-preview-阿青")).toBe(true);
    expect(app.shows("id:agent-preview-小满")).toBe(false);
    await app.hover("id:composer");
    expect(app.shows("id:agent-preview-阿青")).toBe(false);
    expect(app.texts().some(text => text.startsWith("小满 · "))).toBe(false);
    await app.press("搜索工作区");
    await app.waitFor("id:agent-search-input");
    await app.type("id:agent-search-input", "阿青");
    await app.waitFor("id:search-agent-阿青");
    await app.waitFor("id:search-avatar-agent-0");
    expect(app.shows("id:search-agent-小满")).toBe(false);
    await app.keyboard.press("enter");
    await app.waitFor("给阿青发消息");
    expect(app.viewStyle("id:agent-阿青")?.backgroundColor).toBe(selected);
    expect(app.shows("id:agent-search")).toBe(false);
    await app.keyboard.press("mod+k");
    await app.waitFor("id:agent-search-input");
    expect(app.value("id:agent-search-input")).toBe("阿青");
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
    await app.waitFor("id:search-message-quoted-followup");
    expect(app.shows("id:search-agent-小满")).toBe(false);
    expect(app.shows("id:search-agent-阿青")).toBe(false);
    await app.keyboard.press("escape");
  });
}

test("workspace search restores the quoted reply editor on Escape", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:reply-assistant-17");
  await app.press("id:reply-assistant-17");
  await app.waitFor("id:reply-input");
  await app.clear("id:reply-input");
  await app.type("id:reply-input", "引用草稿x");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:agent-search-input");
  await app.type("id:agent-search-input", "阿青");
  await app.waitFor("id:search-agent-阿青");
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-search", { state: "gone" });
  await app.keyboard.press("backspace");
  expect(app.value("id:reply-input")).toBe("引用草稿");
});

test("sidebar icons show a single hint and dismiss it on pointer exit", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:agent-roster");
  for (const toggle of ["收起侧栏", "展开侧栏"]) {
    const labels = [toggle, "搜索工作区", "新建 Agent", "设置", "打开 GitHub 仓库"];
    for (const label of labels) {
      await app.hover(label);
      await app.wait(700);
      expect(app.texts().filter(text => labels.includes(text))).toEqual([label]);
      const expected = label === "搜索工作区" ? ["⌘", "K"] : label === "新建 Agent" ? ["⌘", "N"] : [];
      expect(app.texts().filter(text => ["⌘", "K", "N"].includes(text))).toEqual(expected);
    }
    await app.hover("id:composer");
    await app.wait(300);
    expect(app.texts().some(text => labels.includes(text))).toBe(false);
    await app.press(toggle);
  }
});

test("dragging either divider can fold the panel and both can reopen", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1200, height: 680 });
  await app.waitFor("id:left-divider");
  for (const label of ["收起侧栏", "搜索工作区", "新建 Agent"]) {
    const icon = app.layout(label)!;
    expect(icon.y + icon.height / 2).toBe(21);
  }
  await app.drag("id:left-divider", { x: -120, y: 0 });
  await app.waitFor("展开侧栏");
  await app.drag("id:left-divider", { x: 200, y: 0 });
  await app.waitFor("收起侧栏");
  await app.press("id:avatar");
  await app.waitFor("id:right-divider");
  await app.drag("id:right-divider", { x: 180, y: 0 });
  await app.waitFor("id:task-panel", { state: "gone" });
  await app.press("id:avatar");
  await app.waitFor("id:task-panel");
  await app.press("关闭助手面板");
  await app.waitFor("收起侧栏");
});

test("713pt window temporarily uses the rail while tasks are open", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1200, height: 680 });
  await app.waitFor("id:avatar");
  await app.press("id:avatar");
  await app.waitFor("id:task-panel");
  await app.setViewport(713, 680);
  await app.waitFor("展开侧栏");
  expect(app.shows("id:task-panel")).toBe(true);
  await app.press("关闭助手面板");
  await app.waitFor("收起侧栏");
});

test("resizing preserves the chat budget and restores preferred widths", () => {
  const width = signal(1200), tasks = signal(true);
  const { layout, toggleRosterSize } = createSidePanels(width, tasks, () => false, () => tasks.set(false));
  for (const w of [1200, 980, 856, 855, 713, 712, 711, 640]) {
    width.set(w);
    const { left, right } = layout();
    expect(w - left - right >= 400).toBe(true);
    expect(right >= 240).toBe(true);
  }
  width.set(713);
  expect(layout().left).toBe(72);
  expect(layout().right).toBe(241);
  width.set(1200);
  expect(layout().left).toBe(248);
  expect(layout().right).toBe(372);
  toggleRosterSize();
  width.set(713);
  width.set(1200);
  expect(layout().left).toBe(72);
});

test("new agent respects composition and dialogs and preserves drafts", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
  await app.waitFor("id:composer");
  await app.clear("id:composer");
  await app.type("id:composer", "保留草稿");
  await app.hover("id:send");
  await app.waitFor("换行");
  expect(app.texts().filter(text => ["⇧", "↩"].includes(text))).toEqual(["↩", "⇧", "↩"]);
  await app.hover("id:composer");
  await app.compose("id:composer", "中文候选");
  await app.keyboard.press("mod+n");
  expect(app.shows("id:identity-name")).toBe(false);
  await app.compose("id:composer", "");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:agent-search-input");
  await app.waitFor("选择");
  await app.keyboard.press("mod+n");
  expect(app.shows("id:identity-name")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-search", { state: "gone" });
  await app.keyboard.press("mod+n");
  await app.waitFor("id:identity-name");
  await app.type("id:identity-name", "草稿助手");
  await app.keyboard.press("mod+n");
  await app.keyboard.press("mod+k");
  expect(app.shows("id:agent-search")).toBe(false);
  expect(app.value("id:identity-name")).toBe("草稿助手");
  await app.hover("关闭设置");
  await app.waitFor("Esc");
  await app.keyboard.press("escape");
  await app.waitFor("id:identity-name", { state: "gone" });
  expect(app.value("id:composer")).toBe("保留草稿");
});

test("opening or clearing workspace search shows the roster without a search request", async () => {
  const queries: string[] = [];
  const app = await open("./App.tsx", {
    platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 680, height: 460,
    modules: { "jelli/native": {
      "Jelli.workspaceSearch": (query: string) => { queries.push(query); return []; },
    } },
  });
  await app.waitFor("id:agent-阿青");
  await app.press("搜索工作区");
  await app.waitFor("id:search-agent-阿青");
  await app.type("id:agent-search-input", "xyz");
  await app.waitFor("没有找到匹配的结果");
  await app.clear("id:agent-search-input");
  await app.waitFor("id:search-agent-小满");
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-search", { state: "gone" });
  await app.keyboard.press("mod+k");
  await app.waitFor("id:search-agent-阿青");
  expect(queries.includes("xyz")).toBe(true);
  expect(queries.some(query => !query.trim())).toBe(false);
});
