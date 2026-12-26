import { expect, open, test } from "nsh/test";

// tests/parallel_ui.py runs each case against an isolated daemon and controlled ACP processes.
const openChat = () => open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
const composer = "id:running-tasks";
const running = (title: string) => "label:停止事项 · " + title;

async function findTask(app: Awaited<ReturnType<typeof openChat>>, title: string) {
  // Use the real sidebar navigation before assuming keyboard focus in a newly opened offscreen host.
  await app.press("搜索工作区");
  await app.waitFor("id:agent-search-input");
  await app.type("id:agent-search-input", title);
  await app.waitFor("label:小满 · " + title);
  await app.press("label:小满 · " + title);
  await app.waitFor("id:agent-search", { state: "gone" });
}

test("parallel tasks: stop siblings independently from the composer", async () => {
  const app = await openChat();
  await app.waitFor(running("first"));
  await app.waitFor(running("second"));
  expect(app.shows(composer)).toBe(true);
  await app.press("引用回复 >> nth=0");
  await app.waitFor("id:reply-panel");
  expect(app.count(composer)).toBe(1);
  expect(app.shows("id:reply-panel >> " + composer)).toBe(true);
  await app.press("关闭引用回复");
  await app.press("id:agent-阿青");
  await app.waitFor("给阿青发消息");
  expect(app.shows(composer)).toBe(false);
  await app.press("id:agent-小满");
  await app.waitFor(running("first"));
  await app.waitFor(running("second"));
  await app.press("id:avatar");
  await app.waitFor("id:routines-section");
  expect(app.shows(composer)).toBe(false);
  await app.press("关闭助手面板");
  await app.press(running("second"));
  await app.waitFor(running("second"), { state: "gone" });
  expect(app.shows(running("first"))).toBe(true);
  expect(app.shows("id:task-panel")).toBe(false);
  await app.press(running("first"));
  await app.waitFor(composer, { state: "gone" });
});

test("parallel tasks: approve while a sibling runs in the same directory", async () => {
  const app = await openChat();
  await app.waitFor("允许一次");
  await app.waitFor(running("shared"));
  await app.waitFor(running("approval"));
  expect(app.shows(composer + " >> 正在处理")).toBe(true);
  expect(app.shows(composer + " >> 排队中")).toBe(false);
  await findTask(app, "shared");
  expect(app.shows("id:task-panel")).toBe(false);
  // Typing into the real RichEditor proves focus before the global shortcut;
  // the search must not consume or replace the current draft.
  await app.type("id:composer", "shortcut focus");
  expect(app.value("id:composer")).toBe("shortcut focus");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:agent-search-input");
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-search", { state: "gone" });
  expect(app.value("id:composer")).toBe("shortcut focus");
  await app.clear("id:composer");
  await app.press("允许一次");
  await app.waitFor("允许一次", { state: "gone" });
  await app.waitFor(running("shared"));
  expect(app.shows(composer + " >> 正在处理")).toBe(true);
  expect(app.shows(composer + " >> 排队中")).toBe(false);
});

test("parallel tasks: inspect the interrupted task after restarting", async () => {
  const app = await openChat();
  await app.waitFor("id:avatar");
  expect(app.shows(composer)).toBe(false);
  await findTask(app, "shared");
  await app.waitFor("需要核查");
  expect(app.shows("id:task-panel")).toBe(false);
  expect(app.shows("id:task-followup-input")).toBe(false);
  expect(app.shows(running("shared"))).toBe(false);
});

test("parallel tasks: stop a parent while its child keeps running", async () => {
  const app = await openChat();
  await app.waitFor("允许一次");
  await app.press("允许一次");
  await app.waitFor(running("child"));
  await app.waitFor(composer + " >> 等待协作结果");
  await app.press(running("parent"));
  await app.waitFor(running("parent"), { state: "gone" });
  await app.waitFor(running("child"));
  expect(app.shows("id:task-panel")).toBe(false);
});

test("parallel tasks: show two titles and open the full list", async () => {
  const app = await openChat();
  await app.waitFor("查看全部事项");
  expect(app.shows(running("third"))).toBe(true);
  expect(app.shows(running("second"))).toBe(true);
  expect(app.shows(running("first"))).toBe(false);
  await app.press("查看全部事项");
  await app.waitFor(running("first"));
  await app.press("收起事项");
  expect(app.shows(running("first"))).toBe(false);
});
