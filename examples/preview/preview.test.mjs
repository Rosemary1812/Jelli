import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

async function open(t, prepare) {
  const dir = mkdtempSync(join(tmpdir(), "jelli-preview-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  if (prepare) prepare(dir);
  execFileSync(process.execPath, ["build.mjs", dir, ...(prepare ? [dir] : [])]);
  const manifest = join(dir, "manifest.json");
  const { frames } = JSON.parse(readFileSync(manifest, "utf8"));
  assert.equal(frames.length, 16);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  async function view(file, viewport) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/^https?:/.test(r.url())) errors.push(r.url());
    });
    await page.goto(pathToFileURL(join(dir, file)).href);
    return page;
  }
  if (process.env.CANVAS_CLI) {
    execFileSync(process.execPath, [
      process.env.CANVAS_CLI,
      manifest,
      join(dir, "review.html"),
    ]);
    const page = await view("review.html", { width: 1440, height: 960 });
    await page.waitForSelector("#layers button");
    return { page, scenes: page.frames().slice(1) };
  }
  const scenes = [];
  for (const { file, width, height } of prepare ? frames.slice(0, 1) : frames) {
    scenes.push(await view(file, { width, height }));
  }
  return { scenes };
}

test("workspace, settings and onboarding", async (t) => {
  const { page: p, scenes } = await open(t);
  const [
    chat,
    compact,
    settings,
    search,
    profile,
    identity,
    empty,
    setup,
    missing,
    fail,
    create,
    retry,
    task,
    approval,
    files,
    created,
  ] = scenes;
  const id = (frame, key) => frame.locator(`[data-id="${key}"]`);
  const press = async (locator) => locator.evaluate((el) => el.click());
  const scene = (index) => p?.selectOption("#scenes", { index });
  await id(chat, "composer").fill("海边散步");
  await id(chat, "composer").press("Enter");
  await id(chat, "messages").getByText("海边散步", { exact: true }).waitFor();
  assert.equal(await id(chat, "agent-海月水母").textContent(), "海月水母");
  await press(id(chat, "agent-鳐鱼"));
  await chat.getByLabel("给鳐鱼发消息").waitFor();
  await id(chat, "composer").fill("再找一篇");
  await id(chat, "composer").press("Enter");
  await id(chat, "messages").getByText("再找一篇", { exact: true }).waitFor();
  assert.equal(await id(chat, "agent-鳐鱼").textContent(), "鳐鱼两篇文章已经整理好。");
  await press(chat.getByLabel("收起侧栏"));
  await press(chat.getByLabel("展开侧栏"));
  await press(id(chat, "permission"));
  await press(id(chat, "permission-auto"));
  await chat.getByLabel("对话权限，自动审批").waitFor();
  await press(chat.getByLabel("设置", { exact: true }));
  await id(chat, "app-settings").waitFor();
  await press(chat.getByLabel("关闭应用设置"));
  await scene(1);
  await compact.getByLabel("展开侧栏").waitFor();
  for (const agent of ["0", "1"]) {
    const avatar = id(compact, "roster-avatar-" + agent);
    assert.equal(await avatar.evaluate(el => el.style.width), "54px");
  }
  await scene(2);
  for (const [key, text] of Object.entries({
    engines: "Claude Code",
    shortcuts: "↩",
    about: "A personal workspace for local AI agents.",
    general: "聊天字号",
  })) {
    await press(id(settings, "settings-tab-" + key));
    await settings.getByText(text, { exact: true }).first().waitFor();
  }
  await id(settings, "language").selectOption("en");
  await settings.getByLabel("Close settings").waitFor();
  await scene(0);
  await chat.getByLabel("设置", { exact: true }).waitFor();
  await scene(2);
  await id(settings, "language").selectOption("system");
  await settings.getByLabel("关闭应用设置").waitFor();
  await id(settings, "appearance").selectOption("dark");

  assert.match(
    await id(settings, "app-settings").getAttribute("data-source"),
    /GlobalSettings\.tsx:/,
  );
  await scene(3);
  await id(search, "agent-search-input").fill("鳐鱼");
  await press(id(search, "search-agent-鳐鱼"));
  await search.getByLabel("给鳐鱼发消息").waitFor();
  await scene(4);
  await press(profile.getByLabel("资料库", { exact: true }));
  await id(profile, "library-search").waitFor();
  await press(id(profile, "engine-settings"));
  await id(profile, "engine-dialog").waitFor();
  await press(id(profile, "engine-model-0"));
  const slider = id(profile, "engine-effort-slider");
  const effort = id(profile, "engine-effort");
  assert.equal(await effort.textContent(), "默认");
  assert.equal(await effort.evaluate((el) => el.matches("select") || !!el.querySelector("select")), false);
  await slider.press("ArrowRight");
  assert.equal(await effort.textContent(), "低");
  await slider.press("End");
  assert.equal(await effort.textContent(), "高");
  await slider.press("Home");
  assert.equal(await effort.textContent(), "默认");
  await slider.press("End");
  assert.match(await slider.getAttribute("data-source"), /EffortSlider\.tsx:/);
  await press(id(profile, "engine-apply"));
  await press(id(profile, "engine-settings"));
  await profile.getByLabel("思考强度，高").waitFor();
  await scene(5);
  await identity.getByText("自定义助手").waitFor();
  await press(id(identity, "pick-avatar"));
  const unavailable = identity.getByText("模拟会话不支持此操作。");
  await unavailable.waitFor();
  await press(identity.getByLabel("海星", { exact: true }));
  await unavailable.waitFor({ state: "detached" });
  await press(identity.getByLabel("保存", { exact: true }));
  await id(identity, "settings-panel").waitFor({ state: "detached" });
  await press(identity.getByLabel("编辑助手", { exact: true }));
  await id(identity, "selected-海星").waitFor();
  await scene(6);
  const composer = id(empty, "composer");
  await composer.waitFor();
  if (!p) {
    await empty.setViewportSize({ width: 480, height: 500 });
    // ResizeObserver updates the centered editor after the viewport changes.
    // Measure only once that layout has reached the next rendered frame.
    await empty.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const baseline = (await composer.boundingBox()).y;
    await composer.fill("/");
    await id(empty, "slash-logs").waitFor();
    assert.equal((await composer.boundingBox()).y, baseline);
    await composer.press("t");
    await id(empty, "slash-logs").waitFor({ state: "detached" });
    await id(empty, "slash-tides").waitFor();
    assert.equal((await composer.boundingBox()).y, baseline);
    await id(empty, "send").click();
    await composer.locator('[data-node-type="skill"]').waitFor();
    assert.equal((await composer.boundingBox()).y, baseline);
  }
  await scene(7);
  await press(id(setup, "choose-custom"));
  await setup.getByLabel("ACP 名称").fill("Example");
  await setup.getByLabel("可执行文件").fill("example");
  await press(setup.getByLabel("切换为 JSON"));
  await setup.getByLabel("启动参数", { exact: true }).fill("123");
  await press(id(setup, "add-custom"));
  await setup.getByText("请填写字符串数组").waitFor();
  if (p) {
    await p.click("[data-mode=note]");
    await p
      .locator("#layers button")
      .filter({ hasText: "可执行文件" })
      .last()
      .click();
    assert.match(await p.innerText("#meta"), /SettingsControls\.tsx:/);
    await p.fill("#text", "检查输入框");
    await p.click("#save");
    await p.click("[data-mode=run]");
  }
  await scene(8);
  await missing.getByText("未找到本地 Agent").waitFor();
  await press(id(missing, "choose-pi"));
  await scene(9);
  await id(fail, "choose-codex").waitFor();
  await press(id(fail, "toggle-all"));
  await press(id(fail, "choose-codex"));
  await press(id(fail, "connect-agent"));
  await fail.getByText(/连接超时/).waitFor();
  await press(id(fail, "retry-codex"));
  await fail.getByLabel("助手名字").fill("潮声");
  await press(id(fail, "finish-setup"));
  await fail.getByLabel("给潮声发消息").waitFor();
  await scene(10);
  if (!p) {
    await create.setViewportSize({ width: 480, height: 420 });
    await id(create, "identity-preview").waitFor({ state: "hidden" });
    await id(create, "identity-name").fill("小浪");
    await id(create, "create-engine").click();
    await id(create, "create-default").click();
    assert.equal(await id(create, "identity-name").inputValue(), "小浪");
  }
  await press(id(create, "create-engine"));
  await press(id(create, "create-kernel-claude"));
  await press(id(create, "create-model-anthropic-demo-1"));
  await id(create, "identity-name").fill("小浪");
  await press(create.getByLabel("创建 Agent", { exact: true }));
  await create.getByLabel("给小浪发消息").waitFor();
  await scene(11);
  await id(retry, "composer").fill("草稿");
  await press(id(retry, "retry-unsent"));
  await id(retry, "retry-unsent").waitFor({ state: "detached" });
  assert.equal(await id(retry, "composer").textContent(), "草稿");
  await scene(12);
  const card = id(task, "task-card-demo-task");
  await card.getByText("汇总沿岸水温记录").waitFor();
  await card.getByText("鳐鱼").waitFor();
  await task.getByText("已将汇总工作交给鳐鱼。").waitFor();
  await card.getByText("已完成").waitFor();
  await id(task, "composer").fill("原聊天草稿");
  await press(card);
  await id(task, "task-detail").waitFor();
  assert.equal(await id(task, "task-panel").count(), 0);
  assert.equal(await id(task, "task-followup-input").count(), 1);
  await task.getByText("追问鳐鱼 · 汇总沿岸水温记录", { exact: true }).waitFor();
  assert.equal(await card.getByText("已完成").count(), 1);
  await id(task, "task-followup-input").fill("再核对北岸");
  await press(id(task, "task-followup-send"));
  await press(id(task, "task-history"));
  await id(task, "task-history-content").getByText("再核对北岸", { exact: true }).last().waitFor();
  await press(id(task, "task-detail-close"));
  await id(task, "task-detail").waitFor({ state: "detached" });
  assert.equal(await id(task, "composer").textContent(), "原聊天草稿");
  await press(id(task, "avatar"));
  await press(id(task, "profile-library"));
  await id(task, "agent-library").waitFor();
  await press(card);
  await id(task, "task-detail").waitFor();
  assert.equal(await id(task, "agent-library").count(), 0);
  await press(id(task, "task-detail-close"));
  await id(task, "profile-activity").waitFor();
  await press(id(task, "profile-library"));
  await id(task, "agent-library").waitFor();
  await scene(13);
  await press(approval.getByRole("button", { name: "允许一次" }));
  await approval.getByText("已批准本次读取。").waitFor();
  await scene(14);
  await files.getByText("水温汇总.pdf").first().waitFor();
  await scene(15);
  const cards = created.locator('[data-id^="created-agent-"]');
  const study = cards.nth(0), writing = cards.nth(1);
  assert.equal(await cards.count(), 2);
  await study.getByText("复习助手").waitFor();
  await writing.getByText("写作助手").waitFor();
  await created.locator('[data-id^="created-avatar-"]').first().waitFor();
  await created.getByLabel("给章鱼发消息").waitFor();
  if (!p) {
    const original = created.viewportSize();
    await created.setViewportSize({ width: 390, height: 720 });
    await press(created.getByLabel("切换 Agent"));
    const action = study.getByText("打开对话", { exact: true });
    // ResizeObserver reports the narrower chat column after the roster opens.
    await created.waitForFunction(card => getComputedStyle(card).flexDirection === "column",
      await study.elementHandle());
    const lines = await action.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    });
    assert.equal(lines, 1, "chat action should stay on one line beside an open roster");
    await created.setViewportSize(original);
  }
  await press(study);
  await created.getByLabel("给复习助手发消息").waitFor();
  await press(id(created, "agent-章鱼"));
  await writing.waitFor();
  await press(writing);
  await created.getByLabel("给写作助手发消息").waitFor();
  await scene(2);
  await press(id(settings, "settings-tab-experiments"));
  await press(id(settings, "debug-switch"));
  await press(settings.getByLabel("打开开发者工具"));
  await id(settings, "developer-panel").waitFor();
  await press(settings.getByText("× 关闭 水母 · 开发者工具"));
  if (!p) return;
  await p.click("#compare");
  assert.equal(await p.locator("article:visible").count(), 16);
  await p.click("#reset");
  assert.equal(await p.locator("#notes button").count(), 1);
  await p.setViewportSize({ width: 375, height: 780 });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth),
    375,
  );
});

test("composer rotates one task every four seconds with a read-only counter", async (t) => {
  const { page, scenes: [chat] } = await open(t);
  const browserPage = page ?? chat;
  const { clock } = browserPage;
  const start = new Date("2026-01-01T00:00:00Z");
  await clock.install({ time: start });
  await clock.pauseAt(new Date(start.getTime() + 60_000));
  await chat.goto(chat.url() + "?task-row=1");
  const rows = chat.locator('[data-id="running-tasks"]');
  const visibleTasks = () => rows.locator('[data-id^="task-row-"]:visible')
    .evaluateAll(nodes => nodes.map(node => node.dataset.id.slice("task-row-".length)));
  const checkRow = async (task, index) => {
    assert.deepEqual(await visibleTasks(), [task]);
    assert.ok(await rows.getByText(`${index} / 3`, { exact: true }).isVisible());
    assert.equal(await rows.getByRole("button").count(), 0);
    assert.equal(await rows.getByText("停止", { exact: true }).count(), 0);
  };
  await rows.waitFor();
  await checkRow("row-third", 1);
  await rows.getByText("1 / 3", { exact: true }).click();
  await clock.runFor(3999);
  await checkRow("row-third", 1);
  await clock.runFor(1);
  await checkRow("row-long", 2);
  await clock.runFor(4000);
  await checkRow("row-short", 3);
  await clock.runFor(4000);
  await checkRow("row-third", 1);
  await clock.runFor(4000);
  await checkRow("row-long", 2);

  const evidence = process.env.TASK_ROW_EVIDENCE;
  const title = rows.getByText("核查跨会话恢复后的任务列表与多窗口状态是否正确同步并记录结果", { exact: true });
  for (const width of [1100, 620, 420]) {
    await browserPage.setViewportSize({ width, height: 780 });
    const geometry = await title.evaluate(el => {
      const row = el.closest('[data-id="task-row-row-long"]').getBoundingClientRect();
      const text = el.getBoundingClientRect();
      return { inside: text.left >= row.left && text.right <= row.right, truncated: el.scrollWidth > el.clientWidth };
    });
    assert.ok(geometry.inside);
    if (width === 420) assert.ok(geometry.truncated);
    if (evidence) await browserPage.screenshot({ path: join(evidence, `task-row-after-${width}.png`) });
  }
  await browserPage.setViewportSize({ width: 1100, height: 780 });
  await chat.getByLabel("设置", { exact: true }).click();
  await chat.locator('[data-id="appearance"]').selectOption("dark");
  await chat.getByLabel("关闭应用设置").click();
  await browserPage.setViewportSize({ width: 620, height: 780 });
  if (evidence) await browserPage.screenshot({ path: join(evidence, "task-row-after-dark.png") });
  await checkRow("row-long", 2);

  await chat.goto(chat.url() + "&reply-running=1");
  const stopReply = chat.getByRole("button", { name: "停止回复" });
  await stopReply.waitFor();
  await checkRow("row-third", 1);
  await clock.runFor(4000);
  await checkRow("row-long", 2);
  assert.ok(await stopReply.isVisible());
  await clock.resume();
});

test("Jelli attachment menu selects or dismisses inside the board", async (t) => {
  const {
    page,
    scenes: [frame],
  } = await open(t, (dir) => {
    mkdirSync(join(dir, "app"));
    writeFileSync(
      join(dir, "app/App.tsx"),
      `
      import { mount, View, Text, signal } from "nsh";
      import { Button } from "nsh/base";
      import { Menu } from "nsh/desktop";
      mount(() => {
        const result = signal("idle");
        async function show(event) {
          result.set("pending");
          await Menu.popup([{label: "Reveal", onSelect: () => result.set("selected")}], event.pagePosition);
          result.set(result() + ":closed");
        }
        return <View onContextMenu={show}>
          <Button accessibilityLabel="Attachment"><Text>Report.pdf</Text></Button>
          <Text>{result()}</Text>
        </View>;
      });
    `,
    );
  });

  const file = frame.getByLabel("Attachment");
  await file.click({ button: "right" });
  await frame.getByRole("menuitem", { name: "Reveal" }).click();
  await frame.getByText("selected:closed").waitFor();
  await file.click({ button: "right" });
  await frame.getByRole("menuitem").waitFor();
  await (page ?? frame).keyboard.press("Escape");
  await frame.getByText("pending:closed").waitFor();
  assert.equal(await frame.getByRole("menu").count(), 0);
});

test("activity and file tabs preserve their existing actions", async (t) => {
  const { scenes } = await open(t);
  const [, , , , profile, , , , , , , , task, , files] = scenes;
  const id = (frame, key) => frame.locator(`[data-id="${key}"]`);
  await id(profile, "activity-ongoing").waitFor();
  await id(profile, "activity-task-sidebar-review").getByText(/需要关注/).waitFor();
  await id(profile, "activity-task-sidebar-running").getByText(/正在处理/).waitFor();
  await id(profile, "activity-completed").waitFor();
  assert.equal(await id(profile, "activity-task-sidebar-other").count(), 0);
  await id(profile, "activity-task-sidebar-running").getByText("整理技术阅读笔记", { exact: true }).waitFor();
  assert.equal(await id(profile, "activity-task-sidebar-running").count(), 1);
  assert.equal(await id(profile, "routines-section").evaluate(el =>
    Boolean(el.compareDocumentPosition(el.closest('[data-id="profile-activity"]').querySelector('[data-id="activity-ongoing"]')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
  assert.equal(await id(profile, "activity-ongoing").evaluate(el =>
    Boolean(el.compareDocumentPosition(el.closest('[data-id="profile-activity"]').querySelector('[data-id="activity-completed"]')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
  await id(profile, "activity-task-sidebar-running").click();
  await id(id(profile, "messages"), "task-card-sidebar-running").waitFor();
  await id(profile, "task-request").click();
  await id(profile, "task-detail").getByText("从已有资料提取关键结论").waitFor();
  await id(profile, "task-followup-input").fill("补充书目");
  await profile.keyboard.press("Meta+k");
  assert.equal(await id(profile, "agent-search").count(), 0);
  await profile.keyboard.press("Escape");
  await id(profile, "task-detail").waitFor({ state: "detached" });
  assert.equal(await id(profile, "profile-activity").isVisible(), true);
  await profile.getByRole("button", { name: "关闭助手面板" }).click();
  await id(profile, "task-panel").waitFor({ state: "hidden" });
  await id(profile, "agent-钟形水母").click();
  await id(profile, "avatar").click();
  await id(profile, "activity-task-sidebar-other").waitFor();
  assert.equal(await id(profile, "activity-task-sidebar-running").count(), 0);
  await id(task, "avatar").click();
  await id(task, "activity-task-demo-task").waitFor();
  await id(task, "activity-task-demo-task").getByText("已整理好 **3 个站点** 的水温记录，平均值为 **18.6 °C**。").waitFor();
  await id(task, "activity-task-demo-task").hover();
  await id(task, "activity-task-demo-task").click();
  await id(task, "task-outcome").getByText(/18[.]6/).waitFor();
  await id(task, "task-detail-close").click();
  await id(task, "activity-completed").waitFor();
  assert.equal(await id(task, "profile-custom").count(), 0);
  await id(task, "profile-edit").click();
  await task.getByText("自定义助手", { exact: true }).waitFor();
  await task.keyboard.press("Escape");
  await id(task, "profile-library").getByText("资料库", { exact: true }).waitFor();
  await id(task, "profile-library").click();
  await id(task, "agent-library").waitFor();
  await id(task, "profile-routines").click();
  await id(task, "routines-section").waitFor();
  await id(files, "avatar").click();
  await id(files, "profile-library").click();
  await id(files, "library-files").getByText("水温汇总.pdf", { exact: true }).waitFor();
  await id(files, "library-search").fill("csv");
  await id(files, "library-files").getByText(/沿岸观测记录/).waitFor();
  assert.equal(await id(files, "library-files").getByText("水温汇总.pdf", { exact: true }).count(), 0);
});

test("stopped message becomes a stable continue control on hover", async (t) => {
  const { scenes } = await open(t);
  const retry = scenes[11];
  const id = key => retry.locator(`[data-id="${key}"]`);
  await id("composer").fill("草稿");
  const stopped = id("status-stopped");
  assert.equal(await stopped.getAttribute("aria-label"), "继续执行");
  const idle = await stopped.locator("canvas").evaluate(el => el.toDataURL());
  const position = await id("message-stopped").boundingBox();
  await stopped.hover();
  await retry.waitForFunction(({ idle }) => document.querySelector('[data-id="status-stopped"] canvas').toDataURL() !== idle, { idle });
  assert.deepEqual(await id("message-stopped").boundingBox(), position);
  await id("composer").hover();
  await retry.waitForFunction(({ idle }) => document.querySelector('[data-id="status-stopped"] canvas').toDataURL() === idle, { idle });
  await stopped.click();
  await retry.getByText("继续执行，请先核对当前实际进度，避免重复已完成的操作。", { exact: true }).waitFor();
  assert.equal(await id("composer").textContent(), "草稿");
  assert.equal(await stopped.getAttribute("aria-label"), "执行已停止，已继续");
  assert.equal(await id("retry-unsent").count(), 1);
});

test("rich composer distinguishes picked skill atoms from literal references", async (t) => {
  const { scenes: [chat] } = await open(t);
  const editor = chat.locator('[data-id="composer"]');
  const atom = editor.locator('[data-node-type="skill"]');
  await editor.fill("$tides");
  assert.equal(await atom.count(), 0);
  await editor.press("ControlOrMeta+a");
  await editor.evaluate(el => {
    const data = new DataTransfer();
    data.setData("text/plain", "$tides\nliteral");
    data.setData("text/html", "<p><strong>$tides</strong></p><p>literal</p>");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  assert.deepEqual(await editor.locator("p").allTextContents(), ["$tides", "literal"]);
  assert.equal(await atom.count(), 0);
  assert.equal(await editor.locator("strong").count(), 0);
  await editor.fill("/ti");
  await chat.locator('[data-id="slash-tides"]').waitFor();
  await editor.press("Enter");
  await atom.waitFor();
  assert.equal(await atom.textContent(), "tides");
  await editor.press("ControlOrMeta+z");
  await atom.waitFor({ state: "detached" });
  assert.equal(await editor.textContent(), "/ti");
  await editor.press("ControlOrMeta+Shift+z");
  await atom.waitFor();
  await editor.press("ControlOrMeta+a");
  assert.equal(await editor.evaluate(el => {
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/plain");
  }), "$tides ");
  await editor.press("End");
  await editor.press("Space");
  await editor.press("a");
  await chat.locator('[data-id="agent-鳐鱼"]').click();
  await chat.getByLabel("给鳐鱼发消息").waitFor();
  await chat.locator('[data-id="agent-章鱼"]').click();
  await chat.getByLabel("给章鱼发消息").waitFor();
  await atom.waitFor();
  await editor.press("Enter");
  await chat.locator('[data-id="messages"]').getByText(/^\$tides +a$/).waitFor();
  await atom.waitFor({ state: "detached" });
});

test("long drafts retain line breaks, literal references and a picked skill across agents", async (t) => {
  const { scenes: [chat] } = await open(t);
  const editor = chat.locator('[data-id="composer"]');
  const lines = Array(1000).fill("abcde");
  lines.push("中文🌊 $tides", "", "/ti");
  await editor.press("ControlOrMeta+a");
  await editor.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, lines.join("\n"));
  await chat.locator('[data-id="slash-tides"]').waitFor();
  await editor.press("Enter");
  const atom = editor.locator('[data-node-type="skill"]');
  await atom.waitFor();
  await editor.press("Shift+Enter");
  await editor.pressSequentially("abc");
  await chat.locator('[data-id="agent-鳐鱼"]').click();
  await chat.getByLabel("给鳐鱼发消息").waitFor();
  await chat.locator('[data-id="agent-章鱼"]').click();
  await chat.getByLabel("给章鱼发消息").waitFor();
  await atom.waitFor();
  assert.equal(await atom.count(), 1);
  assert.deepEqual(await editor.locator("p").allTextContents(), [...lines.slice(0, -1), "tides ", "abc"]);
});
