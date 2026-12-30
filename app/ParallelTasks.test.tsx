import { expect, open, test } from "nsh/test";

// tests/parallel_ui.py runs each case against an isolated daemon and controlled ACP processes.
const openChat = () => open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 1000, height: 780, reducedMotion: true });
const composer = "id:running-tasks";
const task = (title: string) => composer + " >> text:" + title;
const working = task("…");
const counter = composer + " >> text:/^[0-9]+ / [0-9]+$/";

async function stopTask(app: Awaited<ReturnType<typeof openChat>>, title: string) {
  await app.press("id:avatar");
  const item = "id:activity-ongoing >> label:" + title;
  await app.waitFor(item);
  expect(app.shows(composer)).toBe(false);
  await app.press(item);
  const stop = "id:task-detail >> label:停止事项";
  await app.waitFor(stop);
  await app.press(stop);
  await app.waitFor("id:task-outcome >> text:/已停止/");
  await app.press("id:task-detail-close");
  await app.waitFor("id:activity-completed >> label:" + title);
  await app.waitFor(item, { state: "gone" });
  await app.press("关闭助手面板");
  await app.waitFor("关闭助手面板", { state: "gone" });
}

async function findTask(app: Awaited<ReturnType<typeof openChat>>, title: string) {
  // Use the real sidebar navigation before assuming keyboard focus in a newly opened offscreen host.
  await app.press("搜索工作区");
  await app.waitFor("id:agent-search-input");
  await app.type("id:agent-search-input", title);
  await app.waitFor("label:小满 · " + title);
  await app.press("label:小满 · " + title);
  await app.waitFor("id:agent-search", { state: "gone" });
}

test("parallel tasks: stop siblings independently from the agent profile", async () => {
  const app = await openChat();
  await app.waitFor(task("1 / 2"));
  expect(app.shows(task("second"))).toBe(true);
  expect(app.shows(task("first"))).toBe(false);
  expect(app.count(working)).toBe(1);
  expect(app.shows(composer + " >> label:/^停止事项/")).toBe(false);
  await app.press("引用回复 >> nth=0");
  await app.waitFor("id:reply-panel");
  expect(app.count(composer)).toBe(1);
  expect(app.shows("id:reply-panel >> " + composer)).toBe(true);
  await app.press("关闭引用回复");
  await app.press("id:agent-阿青");
  await app.waitFor("给阿青发消息");
  expect(app.shows(composer)).toBe(false);
  await app.press("id:agent-小满");
  await app.waitFor(task("1 / 2"));
  await stopTask(app, "second");
  await app.waitFor(task("first"));
  expect(app.shows(counter)).toBe(false);
  expect(app.shows("id:task-panel")).toBe(false);
  await stopTask(app, "first");
  await app.waitFor(composer, { state: "gone" });
});

test("parallel tasks: approve while a sibling runs in the same directory", async () => {
  const app = await openChat();
  await app.waitFor("允许一次");
  await app.waitFor(task("shared"), { timeout: 6500 });
  expect(app.count(working)).toBe(1);
  expect(app.shows(composer + " >> 排队中")).toBe(false);
  await app.waitFor(task("approval"), { timeout: 6500 });
  expect(app.shows(task("2 / 2"))).toBe(true);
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
  await app.waitFor(task("shared"), { timeout: 6500 });
  expect(app.count(working)).toBe(1);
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
  expect(app.shows(task("shared"))).toBe(false);
});

test("parallel tasks: stop a parent while its child keeps running", async () => {
  const app = await openChat();
  await app.waitFor("允许一次");
  await app.press("允许一次");
  await app.waitFor(task("child"));
  await app.waitFor(task("等待协作结果"), { timeout: 6500 });
  expect(app.shows(task("parent"))).toBe(true);
  expect(app.shows(task("2 / 2"))).toBe(true);
  await stopTask(app, "parent");
  await app.waitFor(task("child"));
  expect(app.shows(task("parent"))).toBe(false);
  expect(app.shows(counter)).toBe(false);
  expect(app.shows("id:task-panel")).toBe(false);
});

test("parallel tasks: rotate one title with a non-interactive counter", async () => {
  const app = await openChat();
  await app.waitFor(task("third"));
  expect(app.shows(task("1 / 3"))).toBe(true);
  expect(app.shows(composer + " >> role:button")).toBe(false);
  // A zero-distance drag sends pointer down/up even on non-pressable text.
  await app.drag(task("1 / 3"), { x: 0, y: 0 });
  await app.drag(task("third"), { x: 0, y: 0 });
  expect(app.shows(task("1 / 3"))).toBe(true);
  expect(app.shows(task("second"))).toBe(false);
  expect(app.shows(task("first"))).toBe(false);
  expect(app.count(working)).toBe(1);
  await app.waitFor(task("second"), { timeout: 6500 });
  expect(app.shows(task("2 / 3"))).toBe(true);
  expect(app.shows(task("third"))).toBe(false);
  expect(app.count(working)).toBe(1);
});
