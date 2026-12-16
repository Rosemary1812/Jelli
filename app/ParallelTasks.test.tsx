import { expect, open, test } from "nsh/test";

// tests/parallel_ui.py runs each case against an isolated daemon and controlled ACP processes.
const openChat = () => open("./App.tsx", { platform: "macos", width: 1000, height: 780, reducedMotion: true });
const composer = "id:running-tasks";
const running = (title: string) => "label:查看进行中的事项 · " + title;

test("parallel tasks: direct a running task and stop its sibling", async () => {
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
  await app.waitFor("id:agent-activity");
  expect(app.shows(composer)).toBe(false);
  await app.press("关闭事项面板");
  await app.press(running("first"));
  await app.waitFor("id:task-followup-input");
  await app.type("id:task-followup-input", "JOB-amended");
  await app.press("发送补充");
  await app.waitFor("text:/第 2 轮/");
  await app.press("‹ 最近活动");
  await app.waitFor("id:task-panel >> label:second");
  await app.press("id:task-panel >> label:second");
  await app.press("停止这个事项");
  await app.waitFor("已停止 · 第 1 轮");
  await app.press("关闭事项面板");
  await app.waitFor(running("first"));
  expect(app.shows(running("second"))).toBe(false);
  await app.press("id:avatar");
  await app.waitFor("id:task-panel >> label:first");
  await app.press("id:task-panel >> label:first");
  await app.waitFor("正在处理 · 第 2 轮");
  await app.press("停止这个事项");
  await app.waitFor("已停止 · 第 2 轮");
  await app.press("关闭事项面板");
  await app.waitFor(composer, { state: "gone" });
});

test("parallel tasks: approve while a sibling waits for the directory", async () => {
  const app = await openChat();
  await app.waitFor("仅批准本次");
  expect(app.shows(composer)).toBe(false);
  await app.press("id:avatar");
  await app.waitFor("blocked");
  expect(app.shows("等待发送")).toBe(true);
  await app.press("关闭事项面板");
  await app.press("仅批准本次");
  await app.waitFor(running("blocked"));
  await app.press("id:avatar");
  await app.waitFor("id:task-panel >> label:blocked");
  await app.press("id:task-panel >> label:blocked");
  await app.waitFor("正在处理 · 第 1 轮");
});

test("parallel tasks: inspect the interrupted task after restarting", async () => {
  const app = await openChat();
  await app.waitFor("id:avatar");
  expect(app.shows(composer)).toBe(false);
  await app.press("id:avatar");
  await app.waitFor("id:task-panel >> label:blocked");
  await app.press("id:task-panel >> label:blocked");
  await app.waitFor("需要核查 · 第 1 轮");
  expect(app.shows("发送补充")).toBe(false);
  expect(app.shows("停止这个事项")).toBe(false);
  await app.press("查看执行记录 ›");
  await app.press("关闭事项面板");
});

test("parallel tasks: stop a parent while its child keeps running", async () => {
  const app = await openChat();
  await app.waitFor("仅批准本次");
  await app.press("仅批准本次");
  await app.waitFor(running("child"));
  await app.press("id:avatar");
  await app.waitFor("等待协作结果");
  await app.press("id:task-panel >> label:parent");
  await app.waitFor("等待协作结果 · 第 1 轮");
  await app.press("停止这个事项");
  await app.waitFor("已停止 · 第 1 轮");
  await app.press("‹ 最近活动");
  await app.press("id:task-panel >> label:child");
  await app.waitFor("正在处理 · 第 1 轮");
  await app.press("关闭事项面板");
  await app.waitFor(running("child"));
});

test("parallel tasks: show two titles and open the full list", async () => {
  const app = await openChat();
  await app.waitFor("查看全部事项");
  expect(app.shows(running("third"))).toBe(true);
  expect(app.shows(running("second"))).toBe(true);
  expect(app.shows(running("first"))).toBe(false);
  await app.press("查看全部事项");
  await app.waitFor("id:task-panel >> label:first");
});
