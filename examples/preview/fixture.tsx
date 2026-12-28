// Each frame owns its data. No native calls, workspace reads or persisted settings.
import { createSimulation } from "jelli-simulation";
const scene = window.board.id;
const taskRowDemo = scene === "chat" && new URLSearchParams(location.search).has("task-row");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let sequence = 1,
  serial = 0,
  fail = scene === "setup-2";
let setup = scene.startsWith("setup-") ? "new" : "ready";
const agents = ["章鱼", "鳐鱼", "钟形水母", "海星", "海月水母"].map((name, i) => ({
  id: String(i),
  name: scene === "created" && i === 3 ? "复习助手" : scene === "created" && i === 4 ? "写作助手" : name,
  status: "idle",
  duty: "",
  kernel: "codex",
  mascot: ["octopus", "ray", "bell", "star", "moon"][i],
  lastMessage: [
    "",
    "两篇文章已经整理好。",
    "晚上的安排留了半小时空档。",
    "先从传输层复习吧。",
    "",
  ][i],
}));
const drafts = new Map(),
  settings = new Map();
function message(text, role = "assistant", replyTo = "") {
  return {
    text,
    role,
    id: String(++serial),
    replyTo,
    status: "completed",
    content: [],
    at: new Date().toISOString(),
  };
}
const histories = new Map(
  agents.map((a) => [a.id, a.lastMessage ? [message(a.lastMessage)] : []]),
);
histories.set("0", [
  message("周六想去海边散步，帮我排个轻松点的下午。", "user"),
  message(
    "可以从旧码头出发，沿海边走到灯塔。全程大约两公里，路上有两家可以坐下来歇脚的咖啡馆。",
  ),
  message("想赶上日落，几点出门合适？", "user"),
  message(
    "按傍晚五点半日落来安排，三点半到码头就很宽裕。\n\n15:30　在旧码头下车，沿木栈道往东走\n16:10　在海边喝杯咖啡\n17:00　到灯塔，留半小时看晚霞",
  ),
  message("如果下雨呢？", "user"),
  message("码头旁边有座海洋博物馆。下雨就先逛展，雨停了再沿岸走一段。"),
]);
if (scene === "created") {
  histories.set("0", [
    message("帮我创建一个复习助手和一个写作助手。", "user"),
    { ...message("", "agent"), agentCreated: true, relatedAgentId: "3", status: "sent" },
    { ...message("", "agent"), agentCreated: true, relatedAgentId: "4", status: "sent" },
    { ...message("", "agent"), relatedAgentId: "1", status: "sent" },
    message("已经创建好了，你可以继续在这里聊天。"),
  ]);
  histories.set("3", []);
  histories.set("4", []);
}
const engines = ["codex", "claude", "pi"].map((kernel, i) => ({
  kernel,
  id: kernel,
  name: ["Codex", "Claude Code", "Pi"][i],
  detected: i < 2,
  enabled: true,
  command: kernel,
  args: [],
  model: "",
}));
if (scene === "retry") {
  histories.set("0", [{
    ...message("在本机 Codex 里继续完成这个任务。", "user"),
    id: "stopped",
    status: "cancelled",
    statusDetail: "执行已停止",
  }, {
    ...message("还有别的备选路线吗？", "user"),
    id: "unsent",
    status: "not_sent",
    statusDetail: "ENETUNREACH",
  }]);
}
// Synthetic records for comparing the Activity tab in this isolated scene.
const sidebarTasks = [
  { id: "sidebar-review", title: "核对项目发布说明", goal: "检查文档与测试结果", status: "review" },
  { id: "sidebar-running", title: "整理技术阅读笔记", goal: "从已有资料提取关键结论", status: "running" },
  { id: "sidebar-other", requesterId: "2", assigneeId: "3", title: "其他助手的会话", goal: "不属于当前助手", status: "running" },
  { id: "sidebar-done", title: "汇总本周开发进展", goal: "梳理代码与验证记录", status: "completed", result: "已整理三项改动及验证结果" },
].map(task => ({ requesterId: "0", assigneeId: "1", parentId: "", cwd: "", session: "", turn: "", revision: 1,
  originalGoal: "", eventChainDepth: 0, permissionCeiling: "ask", model: "", handoff: false,
  result: "", trace: "", review: "", error: "", ...task }));
if (scene === "profile") histories.get("0").push({ ...message("已开始整理阅读笔记。"), relatedTaskId: "sidebar-running", relatedAgentId: "1" });
let mainAgentId = "0";
let composerTasks = taskRowDemo ? [
  { id: "row-short", title: "独立复核引擎管理按钮修复", status: "running" },
  { id: "row-long", title: "核查跨会话恢复后的任务列表与多窗口状态是否正确同步并记录结果", status: "waiting" },
  { id: "row-third", title: "整理设计验收记录", status: "queued" },
].map(task => ({ ...task, requesterId: "0", assigneeId: "0", parentId: "", cwd: "", session: "", turn: "", revision: 1,
  originalGoal: "", eventChainDepth: 0, permissionCeiling: "ask", model: "", handoff: false,
  goal: "", result: "", trace: "", review: "", error: "" })) : [];
let debug = false;
const records = new Map();
async function visibleTask(owner, id) {
  const task = (await fixture.snapshot(owner)).tasks.find(item => item.id === id &&
    (item.requesterId === owner || item.assigneeId === owner));
  if (!task) throw new Error("事项不存在或无权查看");
  return task;
}
const fixture = {
  async debugEvents(action) {
    if (action === "enable" || action === "disable")
      debug = action === "enable";
    return JSON.stringify({ enabled: debug, events: [] });
  },
  async resumeGuidance(id, key) {
    const messages = histories.get(id);
    if (messages.some(m => m.id === key && m.status === "cancelled" && m.statusDetail === "执行已停止")) {
      histories.set(id, [
        ...messages.map(m => m.id === key ? { ...m, statusDetail: "执行已停止，已继续" } : m),
        message("继续执行，请先核对当前实际进度，避免重复已完成的操作。", "user", key),
      ]);
      sequence++;
      return;
    }
    histories.set(
      id,
      messages.map((m) =>
        m.id === key ? { ...m, status: "sent", statusDetail: "" } : m,
      ),
    );
    sequence++;
  },
  async start() {},
  async stopTask(_, id) {
    composerTasks = composerTasks.filter(task => task.id !== id);
    sequence++;
  },
  async notificationRoute() {
    return "";
  },
  async snapshot(id) {
    id ||= scene === "empty" && agents.some(a => a.id === "4") ? "4" : mainAgentId;
    const agent = agents.find((a) => a.id === id);
    return {
      sequence,
      setup,
      rosterId: "0",
      mainAgentId,
      selectedAgentId: id,
      agents: agents.map(a => ({ ...a })),
      mainStatus: taskRowDemo && new URLSearchParams(location.search).has("reply-running") ? "running" : "idle",
      runningSessionCount: 0,
      messages: [...histories.get(id)],
      tasks: scene === "profile" ? sidebarTasks : composerTasks,
      attention: [],
      approvals: [],
      routines: [],
      receivedFiles: [],
      permissionMode: agent.permission || "ask",
      effectivePermissionMode: agent.permission || "ask",
      settings: {
        kernel: "codex",
        codexPath: "codex",
        piPath: "pi",
        acpArgs: [],
        acpCommand: "",
        acpName: "",
        acpModel: "",
        provider: "",
        model: "",
        codexModel: "",
        thinkingEffort: "",
        workspace: "",
        duty: "",
        ...settings.get(id),
        name: setup === "new" ? "" : agent.name,
      },
    };
  },
  async taskDetail(owner, id) {
    const task = await visibleTask(owner, id);
    return { task: { ...task }, messages: records.get(id) || [] };
  },
  async continueTask(owner, id, text) {
    const task = await visibleTask(owner, id);
    records.set(id, [...(records.get(id) || []), message(text, "user")]);
    Object.assign(task, { status: "running", revision: task.revision + 1, goal: text, result: "" });
    sequence++;
  },
  draft: (key) => drafts.get(key) || "",
  saveDraft: (k, v) => drafts.set(k, v),
  async flushDrafts() {},
  flushDraftsSync() {},
  newId: () => String(++serial),
  async send(id, _, text, replyTo) {
    histories.get(id).push(message(text, "user", replyTo));
    sequence++;
  },
  async workspaceSearch(q) {
    return [
      ...agents.map((a) => ({
        kind: "agent",
        agentId: a.id,
        id: a.id,
        title: a.name,
        context: a.lastMessage,
      })),
      ...agents.flatMap((a) =>
        histories.get(a.id).map((m) => ({
          kind: "message",
          agentId: a.id,
          id: m.id,
          title: m.text,
          context: m.at,
        })),
      ),
    ].filter((h) => h.title.toLowerCase().includes(q.trim().toLowerCase()));
  },
  async setPermission(id, permission) {
    agents.find((a) => a.id === id).permission = permission;
    sequence++;
  },
  async hasOpenAiKey() { return false; },
  async engineInstallCommands() { return "{}"; },
  async engineInstallStatus() { return "{}"; },
  async localEngines() {
    return [...engines];
  },
  async diagnoseLocalEngine() {
    await delay(350);
  },
  async saveLocalEngine(id, name, command, args, model) {
    id ||= "custom-" + ++serial;
    const item = {
      id,
      name,
      command,
      args,
      model,
      detected: true,
      enabled: true,
      kernel: "custom",
    };
    const old = engines.find((e) => e.id === id);
    if (old) Object.assign(old, item);
    else engines.push(item);
    return id;
  },
  async localUsage() {
    return [
      {
        at: new Date().toISOString(),
        engine: "codex",
        scope: "turn",
        input: "1250",
        output: "386",
        total: "1636",
        agentName: agents[0].name,
      },
    ];
  },
  async agentSkills() {
    return [
      { name: "tides", description: "潮汐观测（示例）", reference: "$tides" },
      { name: "logs", description: "整理日志（示例）", reference: "$logs" },
    ];
  },
  async engineModels(_, { kernel }) {
    const provider = kernel === "claude" ? "anthropic" : "openai";
    return ["标准", "快速"].map((label, i) => ({
      id: "demo-" + i,
      provider,
      label: label + "（示例）",
      efforts: ["low", "medium", "high"],
    }));
  },
  async switchEngine(id, value) {
    settings.set(id, value);
    sequence++;
  },
  async setMainAgent(id) {
    if (!agents.some(a => a.id === id)) throw new Error("Agent 不存在");
    mainAgentId = id;
    sequence++;
  },
  async deleteAgent(id) {
    if (mainAgentId === id) throw new Error("请先更换主 Agent");
    const index = agents.findIndex(a => a.id === id);
    if (index < 0) throw new Error("Agent 不存在");
    agents.splice(index, 1);
    sequence++;
  },
  async renameAgent(id, name, mascot, tint) {
    name = name.trim();
    if (!name) throw new Error("请输入名称");
    if (agents.some(a => a.id !== id && a.name === name)) throw new Error("已有同名 Agent");
    Object.assign(
      agents.find((a) => a.id === id),
      { name, mascot, tint },
    );
    sequence++;
  },
  async createAssistant(name, mascot, tint, engine) {
    const id = "new-" + ++serial;
    agents.push({
      id,
      name,
      mascot,
      tint,
      kernel: engine.kernel,
      status: "idle",
      duty: "",
      lastMessage: "",
    });
    histories.set(id, []);
    settings.set(id, {
      kernel: engine.kernel,
      provider: engine.provider,
      codexModel: engine.kernel === "codex" ? engine.model : "",
      acpModel: engine.kernel === "claude" ? engine.model : "",
      model: engine.kernel === "pi" ? engine.model : "",
    });
    sequence++;
    return id;
  },
  async attachFiles() {
    return "";
  },
  async pickAvatar() {
    throw new Error("模拟会话不支持此操作。");
  },
  async chooseExecutable() {
    return "";
  },
  async discoverAgents() {
    await delay(150);
    return scene === "setup-1"
      ? []
      : ["codex", "claude", "devin", "grok", "qoder"];
  },
  async connectAgent() {
    await delay(450);
    if (fail) {
      fail = false;
      throw Error("连接超时，请重试");
    }
    return "preview";
  },
  async completeSetup(id, value) {
    setup = "ready";
    settings.set(id, value);
    agents[0].name = value.name;
    histories.set(id, []);
    sequence++;
  },
};

const simulation = { task: "已完成", approval: "三个审批", files: "文件" }[
  scene
];
const client = simulation
  ? createSimulation(simulation, { main: agents[0].name, helper: agents[1].name })
  : fixture;
export const Jelli = {
  ...client,
  // Each preview scene fits on one page, including searches and references.
  async desktopSnapshot(id, older, anchor, cursor) {
    const snapshot = await client.snapshot(id);
    if (!older && !anchor && cursor?.sequence === snapshot.sequence) return null;
    const count = snapshot.messages.length;
    return {
      snapshot, mode: "replace", start: 0, end: count, epoch: snapshot.sequence,
      localCount: count, context: [], reuseExchanges: false, reuseContext: false,
    };
  },
  async threadPage() { return { start: 0, messages: [] }; },
  async waitForChange() {
    await delay(5000);
    return (await client.snapshot("")).sequence;
  },
};
