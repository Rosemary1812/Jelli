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
  assert.equal(frames.length, 15);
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
  await id(empty, "composer").waitFor();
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
  assert.equal(await id(retry, "composer").inputValue(), "草稿");
  await scene(12);
  const card = id(task, "task-card-demo-task");
  await card.getByText("汇总沿岸水温记录").waitFor();
  await card.getByText("鳐鱼").waitFor();
  await task.getByText("已将汇总工作交给鳐鱼。").waitFor();
  await card.getByText("已完成").waitFor();
  await press(card);
  assert.equal(await id(task, "task-panel").count(), 0);
  await press(id(task, "avatar"));
  await press(id(task, "profile-library"));
  await id(task, "agent-library").waitFor();
  await press(card);
  assert.equal(await id(task, "agent-library").isVisible(), true);
  assert.equal(await id(task, "task-followup-input").count(), 0);
  await scene(13);
  await press(approval.getByRole("button", { name: "允许一次" }));
  await approval.getByText("已批准本次读取。").waitFor();
  await scene(14);
  await files.getByText("水温汇总.pdf").first().waitFor();
  await scene(2);
  await press(id(settings, "settings-tab-experiments"));
  await press(id(settings, "debug-switch"));
  await press(settings.getByLabel("打开开发者工具"));
  await id(settings, "developer-panel").waitFor();
  await press(settings.getByText("× 关闭 水母 · 开发者工具"));
  if (!p) return;
  await p.click("#compare");
  assert.equal(await p.locator("article:visible").count(), 15);
  await p.click("#reset");
  assert.equal(await p.locator("#notes button").count(), 1);
  await p.setViewportSize({ width: 375, height: 780 });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth),
    375,
  );
});

test("composer task rows keep each Stop action alongside its title", async (t) => {
  const { scenes: [chat] } = await open(t);
  await chat.goto(chat.url() + "?task-row=1");
  const rows = chat.locator('[data-id="running-tasks"]');
  await rows.waitFor();
  const stop = (title) => rows.getByRole("button", { name: `停止事项 · ${title}` });
  const longTitle = "核查跨会话恢复后的任务列表与多窗口状态是否正确同步并记录结果";
  const shortTitle = "独立复核引擎管理按钮修复";
  assert.equal(await stop(shortTitle).count(), 0);
  assert.equal(await stop(longTitle).count(), 1);
  await rows.getByRole("button", { name: "查看全部事项" }).click();
  assert.equal(await stop(shortTitle).count(), 1);
  const evidence = process.env.TASK_ROW_EVIDENCE;
  for (const width of [1100, 620, 420]) {
    await chat.setViewportSize({ width, height: 780 });
    const geometry = await chat.locator('[data-id="task-row-row-long"]').evaluate(row => {
      const title = row.children[1], button = row.querySelector("button");
      return { row: row.getBoundingClientRect().toJSON(), title: title.getBoundingClientRect().toJSON(),
        button: button.getBoundingClientRect().toJSON(), truncated: title.scrollWidth > title.clientWidth };
    });
    assert.ok(geometry.title.right <= geometry.button.left);
    assert.ok(geometry.button.left - geometry.title.right <= 16);
    assert.ok(geometry.button.right <= geometry.row.right);
    if (width === 420) assert.ok(geometry.truncated);
    if (evidence) await chat.screenshot({ path: join(evidence, `task-row-after-${width}.png`) });
  }
  const button = stop(longTitle);
  const background = () => button.evaluate(el => getComputedStyle(el).backgroundColor);
  const idle = await background();
  await button.hover();
  const hovered = await background();
  assert.notEqual(hovered, idle);
  if (evidence) await chat.screenshot({ path: join(evidence, "task-row-after-hover.png") });
  await chat.mouse.down();
  assert.notEqual(await background(), hovered);
  if (evidence) await chat.screenshot({ path: join(evidence, "task-row-after-pressed.png") });
  await chat.mouse.move(0, 0);
  await chat.mouse.up();
  await chat.setViewportSize({ width: 1100, height: 780 });
  await chat.getByLabel("设置", { exact: true }).click();
  await chat.locator('[data-id="appearance"]').selectOption("dark");
  await chat.getByLabel("关闭应用设置").click();
  await chat.setViewportSize({ width: 620, height: 780 });
  if (evidence) await chat.screenshot({ path: join(evidence, "task-row-after-dark.png") });
  await button.click();
  await button.waitFor({ state: "detached" });
  assert.equal(await stop(shortTitle).count(), 1);
  await chat.goto(chat.url() + "&reply-running=1");
  await chat.getByRole("button", { name: "停止回复" }).waitFor();
  assert.equal(await stop(longTitle).count(), 1);
  assert.notEqual(await stop(longTitle).getAttribute("data-id"), await chat.getByRole("button", { name: "停止回复" }).getAttribute("data-id"));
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
  await id(profile, "activity-task-sidebar-running").getByText(/发起的会话/).waitFor();
  assert.equal(await id(profile, "activity-task-sidebar-running").count(), 1);
  assert.equal(await id(profile, "routines-section").evaluate(el =>
    Boolean(el.compareDocumentPosition(el.closest('[data-id="profile-activity"]').querySelector('[data-id="activity-ongoing"]')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
  assert.equal(await id(profile, "activity-ongoing").evaluate(el =>
    Boolean(el.compareDocumentPosition(el.closest('[data-id="profile-activity"]').querySelector('[data-id="activity-completed"]')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
  await id(profile, "activity-task-sidebar-running").click();
  await id(profile, "activity-open-sidebar-running").click();
  await id(profile, "task-panel").waitFor({ state: "hidden" });
  await id(profile, "agent-钟形水母").click();
  await id(profile, "avatar").click();
  await id(profile, "activity-task-sidebar-other").waitFor();
  assert.equal(await id(profile, "activity-task-sidebar-running").count(), 0);
  await id(task, "avatar").click();
  await id(task, "activity-task-demo-task").waitFor();
  await id(task, "activity-task-demo-task").hover();
  await id(task, "activity-task-demo-task").click();
  await id(task, "activity-completed").getByText("已整理好 **3 个站点** 的水温记录，平均值为 **18.6 °C**。", { exact: true }).waitFor();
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
  assert.equal(await id("composer").inputValue(), "草稿");
  assert.equal(await stopped.getAttribute("aria-label"), "执行已停止，已继续");
  assert.equal(await id("retry-unsent").count(), 1);
});
