import { expect, open, test } from "nsh/test";
import { verifyNavigation } from "./verify-navigation";

verifyNavigation("sample workspace", undefined, "./Harness.tsx", { query: "水温", selector: "id:search-message-question" });

test("thread: Escape keeps query, selection keeps draft, explicit send includes the reference and body", async () => {
  const app = await open("./SkillHarness.tsx", { platform: "macos", reducedMotion: true });
  await app.waitFor("id:reply-answer");
  await app.press("id:reply-answer");
  await app.type("id:reply-input", "/");
  await app.waitFor("id:slash-menu");
  await app.keyboard.press("escape");
  expect(app.shows("id:slash-menu")).toBe(false);
  expect(app.value("id:reply-input")).toBe("/");
  await app.type("id:reply-input", "fore");
  await app.press("id:slash-tides");
  expect(app.value("id:reply-input")).toBe("$tides ");
  await app.type("id:reply-input", "today");
  await app.press("id:reply-send");
  await app.waitUntil(() => app.value("id:reply-input") === "" && app.shows("id:reply-panel >> $tides today"));
});

test("keyboard selects a skill; other Agent has no actions or borrowed skills", async () => {
  const app = await open("./SkillHarness.tsx", { platform: "macos", width: 1000, reducedMotion: true });
  await app.waitFor("id:composer");
  await app.type("id:composer", "/");
  await app.waitFor("id:slash-sample");
  const selected = (name: string) => app.accessibility(`id:slash-${name}`)?.selected;
  expect(selected("sample")).toBe(true);
  await app.hover("id:slash-tides");
  expect(selected("sample")).toBe(false);
  expect(selected("tides")).toBe(true);
  await app.keyboard.press("up");
  expect(selected("sample")).toBe(true);
  expect(selected("tides")).toBe(false);
  await app.keyboard.press("down");
  expect(selected("tides")).toBe(true);
  await app.keyboard.press("enter");
  expect(app.value("id:composer")).toBe("$tides ");
  await app.type("id:composer", "report"); await app.submit("id:composer");
  await app.waitUntil(() => app.texts().includes("$tides report"));
  await app.type("id:composer", "/"); await app.waitFor("id:slash-menu");
  await app.press("id:agent-阿青");
  await app.waitUntil(() => app.value("id:composer") === "");
  await app.type("id:composer", "/"); await app.submit("id:composer");
  await app.waitUntil(() => app.value("id:composer") === "" && app.texts().includes("/"));
  expect(app.shows("id:slash-menu")).toBe(false);
});

test("undo a pick and restore only picked references as tags", async () => {
  const app = await open("./SkillHarness.tsx", { platform: "macos", reducedMotion: true });
  const input = "id:composer";
  await app.waitFor(input);
  await app.type(input, "/ti");
  await app.press("id:slash-tides");
  expect(app.texts().includes("tides")).toBe(true);
  await app.keyboard.press("mod+z");
  expect(app.value(input)).toBe("/ti");
  await app.keyboard.press("mod+shift+z");
  await app.type(input, "$tides 正文");
  await app.press("id:agent-阿青");
  await app.waitUntil(() => app.value(input) === "");
  await app.press("id:agent-小满");
  await app.waitUntil(() => app.value(input) === "$tides $tides 正文");
  expect(app.texts().filter(text => text === "tides").length).toBe(1);
  await app.submit(input);
  await app.waitUntil(() => app.texts().includes("$tides $tides 正文"));
});

test("narrow picker inserts the full reference for a long skill without a description", async () => {
  const app = await open("./SkillHarness.tsx", { platform: "macos", width: 380, reducedMotion: true });
  await app.waitFor("id:composer");
  await app.type("id:composer", "/coastal");
  const name = "coastal-observation-and-tidal-forecast-review";
  await app.waitFor(`id:slash-${name}`);
  await app.press(`id:slash-${name}`);
  expect(app.value("id:composer")).toBe(`$${name} `);
  expect(app.shows("id:slash-menu")).toBe(false);
});

test("send literal slash text, paths and URLs", async () => {
  const app = await open("./SkillHarness.tsx", { platform: "macos", reducedMotion: true });
  await app.waitFor("id:composer");
  for (const text of ["/tides", "/model", "/tmp/project", "https://example.org/a/b", "notes / ideas"]) {
    await app.type("id:composer", text);
    if (text === "/tides") { await app.waitFor("id:slash-tides"); await app.keyboard.press("escape"); }
    expect(app.shows("id:slash-menu")).toBe(false);
    await app.submit("id:composer");
    await app.waitUntil(() => app.value("id:composer") === "" && app.texts().includes(text));
  }
}, 30000);

test("a running task shows a new file without reopening or losing its draft", async () => {
  const app = await open("./TaskDeliveryHarness.tsx", { platform: "macos", reducedMotion: true, localeSettings: { languages: ["zh-CN"] } });
  await app.waitFor("id:task-card-demo-task");
  await app.press("id:task-card-demo-task");
  await app.waitFor("id:task-followup-input");
  await app.type("id:task-followup-input", "待发草稿");
  await app.waitFor("id:task-detail >> 水温汇总.pdf");
  expect(app.shows("id:task-outcome >> text:/正在处理/")).toBe(true);
  expect(app.value("id:task-followup-input")).toBe("待发草稿");
  await app.press("id:task-detail-close");
  await app.press("id:task-card-demo-task");
  await app.waitFor("id:task-followup-input");
  expect(app.value("id:task-followup-input")).toBe("待发草稿");
});

test("reopening a task while sending clears the submitted draft on success", async () => {
  const app = await open("./TaskFollowUpHarness.tsx", { platform: "macos", width: 1000, reducedMotion: true });
  const card = "id:task-card-demo-task", input = "id:task-followup-input";
  await app.waitFor(card);
  await app.press(card);
  await app.waitFor(input);
  await app.type(input, "再核对北岸");
  await app.press("id:task-followup-send");
  await app.press("id:task-detail-close");
  await app.waitFor("id:task-detail", { state: "gone" });
  await app.press(card);
  await app.waitFor("id:task-history");
  await app.press("id:task-history");
  await app.waitFor("id:task-history-content >> text:/再核对北岸/");
  expect(app.value(input)).toBe("");
});

test("completed task deliveries share one gallery in the original chat and open documents separately", async () => {
  const app = await open("./TaskGalleryHarness.tsx", { platform: "macos", reducedMotion: true,
    width: 1000, height: 780, localeSettings: { languages: ["zh-CN"] } });
  const card = "id:task-card-demo-task";
  await app.waitFor(card);
  await app.waitFor("GIF");
  expect(app.count("预览 chart.png")).toBe(1);
  expect(app.count("预览 trend.gif")).toBe(1);
  expect(app.count("打开 水温汇总.pdf")).toBe(1);
  const y = app.layout(card)!.y;
  await app.press("预览 chart.png");
  await app.waitFor("label:chart.png");
  await app.press("下一张");
  await app.waitFor("label:trend.gif");
  await app.press("id:gallery-content", { position: { x: 5, y: 5 } });
  await app.waitFor("id:media-gallery", { state: "gone" });
  expect(app.layout(card)!.y).toBe(y);
  await app.press("预览 trend.gif");
  await app.waitFor("label:trend.gif");
  await app.press("下一张");
  await app.waitFor("label:chart.png");
  await app.press("关闭图库");
  await app.press("打开 水温汇总.pdf");
  await app.waitFor('["/demo/report.pdf",false]');
});

test("compact roster keeps agents above tools and moves the separator with pins", async () => {
  const app = await open("./Harness.tsx", { platform: "macos", width: 1000, height: 320, reducedMotion: true,
    localeSettings: { languages: ["zh-CN"] }, storage: { "harness.scene": "请示频道" } });
  await app.waitFor("id:agent-阿青");
  await app.press("收起侧栏");
  const frame = (id: string) => app.layout(id)!;
  const roster = frame("id:agent-roster-scroll");
  expect(frame("id:agent-小满").y).toBe(roster.y);
  expect(frame("id:roster-separator").y < frame("id:agent-阿青").y).toBe(true);
  for (const label of ["展开侧栏", "新建 Agent", "搜索工作区", "id:channel-entry", "设置", "打开 GitHub 仓库"]) {
    const tool = frame(label);
    expect(tool.y >= roster.y + roster.height && tool.y + tool.height <= 320).toBe(true);
  }
  await app.scroll("id:agent-roster-scroll", 300);
  await app.rightClick("id:agent-阿青");
  await app.press("置顶");
  expect(app.shows("id:roster-separator")).toBe(false);
  await app.press("id:channel-entry");
  await app.waitFor("id:channel-messages");
});
