import type { Message as ChannelMessage } from "./channel-state";
import type { Agent, Message, JelliModule, Snapshot, Task } from "jelli/native";

import progress from "./task-progress.json";
import descriptions from "./scene-descriptions.json";

const taskStates: Record<string, string> = {
  任务委派: "approval", 执行中: "running", 已完成: "completed", 事项记录: "completed", 事项进度: "review", 执行失败: "failed", 已停止: "cancelled",
};
export const scenes = Object.keys(descriptions);

const summary = "已整理好 **3 个站点** 的水温记录，平均值为 **18.6 °C**。";
const main = "demo-main", helper = "demo-helper";
const unsupported = async (): Promise<never> => { throw new Error("模拟会话不支持此操作。"); };

function message(id: string, role: string, text: string, status = "completed"): Message {
  return { id, role, text, status, editedAt: "", editHistory: [], exchangeFrom: "", exchangeTo: "", agentProse: false, agentCreated: false, at: new Date().toISOString(), replyTo: "", statusDetail: "",
    relatedAgentId: "", relatedTaskId: "", content: [] };
}

function conversation(scene: string, task: Task | undefined, pending: boolean, helperName: string): Message[] {
  const question = message("question", "user", scene === "事项进度" ? progress.goal : "帮我汇总沿岸站点的水温。", scene === "正在等待" ? "queued" : "sent");
  if (scene === "创建助手") return [
    message("create-request", "user", "帮我创建一个复习助手和一个写作助手。"),
    { ...message("created-study", "agent", "", "sent"), agentCreated: true, relatedAgentId: "demo-study" },
    { ...message("created-writing", "agent", "", "sent"), agentCreated: true, relatedAgentId: "demo-writing" },
    { ...message("event", "agent", "", "sent"), relatedAgentId: helper },
    message("create-response", "assistant", "已经创建好了，你可以继续在这里聊天。"),
  ];
  if (scene === "消息重试") return [{ ...question, status: "not_sent", statusDetail: "网络连接已断开" }];
  if (scene === "请示频道") return [question, message("answer", "assistant", "请在请示频道确认水温汇总范围。")];
  if (scene === "正在等待") return [question];
  const answer = message("answer", "assistant", pending ? "需要你确认后才能读取观测记录。" : summary);
  if (scene === "正在思考" || scene === "正在回复") {
    answer.status = "streaming";
    answer.text = scene === "正在思考" ? "" : "已整理好 **3 个站点** 的水温记录，";
  }
  if (task) {
    answer.relatedTaskId = task.id;
    answer.relatedAgentId = helper;
    answer.text = scene === "事项进度" ? `已将报告导出交给${helperName}。` : `已将汇总工作交给${helperName}。`;
  }
  if (scene === "文件") {
    answer.content.push({ id: "demo-files", kind: "files", version: 1, agentId: main, session: "demo",
      data: JSON.stringify({ files: [
        { id: "report", name: "水温汇总.pdf", size: 1860000, kind: "file", path: "/demo/report.pdf" },
        { id: "table", name: "沿岸观测记录—三站点历史数据对照与异常备注（最终修订版）.csv", size: 38042, kind: "file", path: "/demo/table.csv" },
      ] }) });
  }
  if (scene === "交互页面") {
    answer.content.push({ id: "demo-page", kind: "ui", version: 1, agentId: main, session: "demo",
      data: JSON.stringify({ title: "沿岸观测 · 三站点水温", revision: 1, submitted_id: null, state: {},
        html: '<h3>水温记录</h3><p>北岸　18.4 °C</p><p>东湾　19.2 °C</p><p>南港　18.2 °C</p><button onclick="window.jelli.submit(\'confirm\',{})">确认数据</button>' }) });
  }
  return [question, answer];
}

// Each window owns its data. The native module is imported only for types.
export function createSimulation(scene: string, names = { main: "小满", helper: "阿青" }): JelliModule {
  const agents: Agent[] = [
    { id: main, name: names.main, duty: "个人助手", kernel: "codex", avatarId: "", mascot: "octopus", tint: "", status: "idle", activity: "", error: "", lastIncomingId: "", lastMessage: "" },
    { id: helper, name: names.helper, duty: "整理观测记录", kernel: "codex", avatarId: "", mascot: "ray", tint: "", status: "idle", activity: "", error: "", lastIncomingId: "", lastMessage: "" },
    ...(scene === "创建助手" ? [
      { id: "demo-study", name: "复习助手", duty: "", kernel: "codex", avatarId: "", mascot: "star", tint: "", status: "idle", activity: "", error: "", lastIncomingId: "", lastMessage: "" },
      { id: "demo-writing", name: "写作助手", duty: "", kernel: "codex", avatarId: "", mascot: "moon", tint: "", status: "idle", activity: "", error: "", lastIncomingId: "", lastMessage: "" },
    ] : []),
  ];
  let mainAgentId = main;
  function agent(id: string) {
    const target = agents.find(a => a.id === id);
    if (!target) throw new Error("Agent 不存在");
    return target;
  }
  const status = taskStates[scene];
  let task: Task | undefined = status ? {
    id: "demo-task", requesterId: main, assigneeId: helper, parentId: "", revision: 1, permissionCeiling: "ask",
    model: "", handoff: false, originalGoal: "", eventChainDepth: 0,
    title: "汇总沿岸水温记录", goal: "按站点计算平均水温，并返回汇总报告。", status,
    cwd: "", session: "demo", turn: "", result: status === "completed" ? summary : "",
    trace: "", review: "", error: status === "failed" ? "文件不存在，无法读取。" : "",
  } : undefined;
  if (task && scene === "事项进度") {
    task.title = progress.title;
    task.goal = progress.goal;
    task.result = progress.updates.join("\n\n");
  }
  const multiple = scene === "跨会话审批";
  const count = multiple ? 2 : scene === "三个审批" ? 3 : ["单个审批", "超长命令", "审批断线", "任务委派"].includes(scene) ? 1 : 0;
  const owner = task ? helper : main;
  const files = ["观测记录.csv", "站点目录.csv", "历史水温.csv"];
  let approvals = files.slice(0, count).map((file, index) => ({
    agent: multiple && index === 1 ? helper : owner,
    id: "approval-" + (index + 1), taskId: task?.id ?? "", status: "pending",
    category: "", options: multiple ? ["accept", "acceptForSession", "decline"] : [], answer: "", answeredBy: "", taskRevision: task?.revision ?? 0, eventChainDepth: 0,
    method: multiple ? "confirm" : "item/commandExecution/requestApproval",
    detail: multiple ? "item/commandExecution/requestApproval\n" + JSON.stringify({ command: "cat " + file })
      : scene === "超长命令" ? "cat " + Array.from({ length: 48 }, (_, i) => "站点-" + (i + 1) + "/观测记录.csv").join(" ") : "cat " + file,
  }));
  const chats: Record<string, Message[]> = {
    [main]: conversation(scene, task, count > 0, names.helper),
    [helper]: multiple ? [message("ask", "assistant", "需要你确认后才能读取站点目录。")]
      : task ? [{ ...message("assignment", "assistant", task.result || task.error || task.goal), relatedTaskId: task.id,
          content: scene === "事项记录" ? [{ id: "demo-task-file", kind: "files", version: 1, agentId: helper, session: "demo",
            data: JSON.stringify({ files: [{ id: "report", name: "水温汇总.pdf", size: 1860000, kind: "file", path: "/demo/report.pdf" }] }) }] : [] }] : [],
    ...(scene === "创建助手" ? { "demo-study": [], "demo-writing": [] } : {}),
  };
  const drafts = new Map<string, string>();
  let defaultAgentPermission = "ask";
  let telegramEnabled = false, telegram = "off", paused = true;
  function telegramStatus() {
    const paired = telegram === "paired";
    return JSON.stringify({
      demo: true, state: telegram, bot: "@JelliDemoBot", device: "示例电脑", error: "",
      code: telegram === "pairing" ? "demo-pairing-code" : "", link: "", expires: Math.floor(Date.now() / 1000) + 300,
      topics: paired ? agents.map(agent => ({ agentId: agent.id, sessionId: "demo-" + agent.id,
        name: agent.name, main: agent.id === mainAgentId, paused: agent.id === helper && paused })) : [],
    });
  }
  const permissions = new Map<string, string>();
  let sequence = 1, serial = 0, offline = false;
  const newId = () => "demo-" + (++serial);
  let session = scene === "会话恢复" ? "demo-locked" : "";
  const problem = (id: string) => id === main && session === "demo-locked" ? "thread demo-locked already has an active writer" : "";
  let channelEnabled = scene === "请示频道";
  const entries: ChannelMessage[] = channelEnabled ? [{
    id: "scope", role: "assistant", agent_id: helper, text: "需要汇总哪些站点的水温？",
    created_at: new Date().toISOString(), question_id: "scope-question", status: "pending",
    options: ["全部站点", "仅北岸"], answer: "", reply_to: "", deliveries: [],
  }] : [];
  function channelState() {
    if (!channelEnabled) throw new Error("请示频道未开启");
    return JSON.stringify({ sequence, messages: entries, busy: false, error: "", approvals: [] });
  }
  function snapshot(agentId: string): Snapshot {
    const selected = agent(agentId || mainAgentId);
    const messages = chats[selected.id];
    const mode = permissions.get(selected.id) ?? "ask";
    return {
      sequence, defaultAgentPermission, telegramEnabled, channelEnabled, channelPending: channelEnabled ? entries.filter(m => m.status === "pending").length : 0, setup: "ready", rosterId: main, mainAgentId, selectedAgentId: selected.id, messages,
      agents: agents.map(a => ({ ...a,
        lastIncomingId: chats[a.id].findLast(m => m.role === "assistant" && m.status === "completed")?.id ?? "",
        lastMessage: chats[a.id].findLast(m => m.role === "assistant" && m.status === "completed" && m.text.trim())?.text ?? "",
        error: problem(a.id),
        status: problem(a.id) ? "error" : approvals.some(r => r.agent === a.id) ? "approval" : a.id === helper && task?.status === "running" ? "running" : "idle" })),
      mainStatus: problem(selected.id) ? "error" : messages.some(m => m.status === "streaming") ? "running" : "idle",
      permissionMode: mode, effectivePermissionMode: mode, permissionDetail: "",
      approvals: approvals.filter(a => a.agent === selected.id).map(({ agent, ...request }) => request),
      attention: approvals.map(a => ({ kind: "approval", agentId: a.agent, id: a.id, taskId: a.taskId,
        title: multiple ? "读取观测文件" : scene === "超长命令" ? "读取全部站点记录" : "读取" + a.detail.slice(4) })),
      tasks: task ? [task] : [], memories: [], routines: scene === "定时任务" && selected.id === main ? [{
        id: "demo-news", version: 1, agentId: main, agentName: selected.name, title: "每日新闻",
        frequency: "weekly", weekdays: [1, 2, 3, 4, 5], time: "09:00", timezone: "Asia/Shanghai",
        nextAt: "2035-09-03T09:00:00+08:00", enabled: true, state: "active", mode: "standalone",
        originalRequest: "工作日早上九点，独立整理 AI 新闻给我。",
        prompt: "查阅官方公告，整理过去 24 小时的 AI 新闻。每条附来源链接和发布时间，合并重复报道。没有更新时请说明。",
        legacyAction: "", sourceId: "", targetId: "", lastResult: "", notification: "", history: [],
      }] : [], receivedFiles: [], activity: "", error: problem(selected.id), piSession: selected.id === main ? session : "",
      runningSessionCount: Number(task?.status === "running"), approvalSessionCount: new Set(approvals.map(a => a.agent)).size,
      queuedSessionCount: Number(messages.some(m => m.status === "queued")),
      settings: { kernel: selected.kernel, duty: selected.duty, name: selected.name, workspace: "", acpCommand: "",
        acpName: "", acpArgs: [], acpModel: "", piPath: "", codexPath: "", codexModel: "", thinkingEffort: "", provider: "", model: "" },
    };
  }
  function respond(id: string, text: string) {
    chats[id] = [...chats[id], message(newId(), "assistant", text)];
    sequence++;
  }
  function decide(id: string, request: string, accept: boolean, scoped = false) {
    const item = approvals.find(a => a.agent === id && a.id === request);
    if (offline || !item || (scoped && !item.options.includes("acceptForSession"))) throw new Error("无法处理这项审批。");
    approvals = approvals.filter(a => a !== item);
    if (task) task = { ...task, status: accept ? "running" : "cancelled" };
    respond(id, scoped ? "仅在本会话允许读取。" : accept ? (task ? "已获批准，正在汇总水温记录。" : "已批准本次读取。") : "你已拒绝这次请求，未读取文件。");
  }
  return {
    newId,
    traceInteraction() {},
    async interactionLog() { return JSON.stringify({ enabled: false, missed: 0, rows: [] }); },
    async channelSetEnabled(enabled) { channelEnabled = enabled; sequence++; },
    async channelRead() { return channelState(); },
    async channelSend(request, text, quote, visible) {
      if (!channelEnabled || !text.trim()) return unsupported();
      if (entries.some(m => m.role === "user" && m.id === request)) return channelState();
      const source = entries.find(m => m.id === quote);
      if (quote && (!source || !visible)) throw new Error("引用的频道消息不存在");
      const question = source ?? entries.find(m => m.status === "pending");
      if (question?.status === "pending") {
        question.status = "answered";
        question.answer = text;
      }
      entries.push({
        id: request, role: "user", agent_id: "", text, created_at: new Date().toISOString(),
        question_id: "", status: "sent", options: [], answer: "", reply_to: quote,
        deliveries: [{ agent_id: question?.agent_id || mainAgentId, text, status: "delivered" }],
      });
      sequence++;
      return channelState();
    },
    async start() { offline = false; },
    async recoverSession(id, expected, fresh, fork) {
      if (!problem(id) || expected !== session) throw new Error("会话不存在或已切换");
      if (fresh === fork) throw new Error(problem(id));
      session = newId();
      sequence++;
    },
    async reconnect() { offline = false; },
    async snapshot(id) {
      if (offline) throw new Error("后台连接已断开");
      const result = snapshot(id);
      if (scene === "审批断线" && sequence === 1) { offline = true; sequence++; }
      return result;
    },
    async taskDetail(id, taskId) {
      if (!task || task.id !== taskId || ![task.requesterId, task.assigneeId].includes(id)) throw new Error("事项不存在或无权查看");
      return { task, messages: chats[helper].filter(m => m.relatedTaskId === taskId) };
    },
    desktopSnapshot: unsupported, threadPage: unsupported, waitForChange: unsupported,
    async notificationRoute() { return ""; },
    draft: key => drafts.get(key) ?? "",
    saveDraft(key, text) { drafts.set(key, text); },
    async flushDrafts() {},
    flushDraftsSync() {},
    async setDefaultAgentPermission(mode) { defaultAgentPermission = mode; sequence++; },
    async setPermission(id, mode) { permissions.set(id, mode); sequence++; },
    async approveForSession(id, request) { decide(id, request, true, true); },
    async approve(id, request, accept) { decide(id, request, accept); },
    async send(id, key, text, replyTo) {
      if (offline) throw new Error("后台连接已断开");
      chats[id] = [...chats[id], { ...message(key, "user", text, "sent"), replyTo }];
      respond(id, "收到，已记录你的要求。");
    },
    async stop(id) {
      chats[id] = chats[id].map(m => ["queued", "streaming"].includes(m.status) ? { ...m, status: "interrupted" } : m);
      sequence++;
    },
    async stopTask(_, id) {
      if (!task || task.id !== id) return unsupported();
      task = { ...task, status: "cancelled" };
      approvals = [];
      sequence++;
    },
    async continueTask(owner, id, goal) {
      if (!task || task.id !== id || ![task.requesterId, task.assigneeId].includes(owner) || approvals.length || !goal.trim()) return unsupported();
      chats[helper].push({ ...message(newId(), "user", goal, "queued"), relatedTaskId: id });
      task = { ...task, goal, revision: task.revision + 1, status: "running", result: "", error: "" };
      sequence++;
    },
    async submitUi(id, uiId, revision, eventId) {
      const page = chats[id].flatMap(m => m.content).find(p => p.kind === "ui" && p.id === uiId);
      if (!page) return unsupported();
      const data = JSON.parse(page.data);
      if (data.revision !== revision || data.submitted_id) return unsupported();
      chats[id] = chats[id].map(m => ({ ...m, content: m.content.map(p => p === page
        ? { ...p, data: JSON.stringify({ ...data, submitted_id: eventId }) } : p) }));
      respond(id, "已确认三个站点的数据。");
    },
    async workspaceSearch(query) {
      return agents.flatMap(a => chats[a.id].filter(m => m.text.includes(query)).map(m => ({
        kind: "message", agentId: a.id, id: m.id, title: m.text, context: a.name,
      })));
    },
    async attachmentPreview() { return JSON.stringify({ files: [] }); },
    installEngine: unsupported, cancelEngineInstall: unsupported, async engineInstallStatus() { return "{}"; }, async engineInstallCommands() { return "{}"; },
    async hasOpenAiKey() { return false; }, saveOpenAiKey: unsupported, removeOpenAiKey: unsupported,
    async telegramSetEnabled(enabled) { telegramEnabled = enabled; sequence++; },
    async telegramStatus() {
      if (!telegramEnabled) return unsupported();
      if (telegram === "pairing") telegram = "paired";
      return telegramStatus();
    },
    async telegramConnect(value) {
      if (!telegramEnabled || value !== "demo") return unsupported();
      telegram = "pairing";
      return telegramStatus();
    },
    async telegramPair() {
      if (!telegramEnabled) return unsupported();
      telegram = "pairing";
      return telegramStatus();
    },
    async telegramDisconnect() {
      if (!telegramEnabled) return unsupported();
      telegram = "off";
      return telegramStatus();
    },
    async telegramResume(id, sid) {
      if (!telegramEnabled || id !== helper || sid !== "demo-" + id || telegram !== "paired") return unsupported();
      paused = false;
      return telegramStatus();
    },
    async localEngines() { return []; }, async localUsage() { return []; },
    async discoverAgents() { return []; }, async engineModels() { return []; }, async agentSkills() { return []; },
    engineMetadata: unsupported, setEngineEnabled: unsupported,
    debugEvents: unsupported, diagnoseLocalEngine: unsupported, saveLocalEngine: unsupported,
    switchEngine: unsupported, connectAgent: unsupported, completeSetup: unsupported,
    async resumeGuidance(id, key) {
      const pending = chats[id].find(m => m.id === key && ["not_sent", "paused"].includes(m.status));
      if (!pending) return unsupported();
      chats[id] = chats[id].map(m => m === pending ? { ...m, status: "sent", statusDetail: "" } : m);
      respond(id, summary);
    },
    changeSchedule: unsupported, createAssistant: unsupported,
    async renameAgent(id, name, mascot, tint) {
      const target = agent(id);
      name = name.trim();
      if (!name) throw new Error("请输入名称");
      if (agents.some(a => a.id !== id && a.name === name)) throw new Error("已有同名 Agent");
      Object.assign(target, { name, mascot, tint });
      sequence++;
    },
    async setMainAgent(id) {
      mainAgentId = agent(id).id;
      sequence++;
    },
    async deleteAgent(id) {
      const target = agent(id);
      if (id === mainAgentId) throw new Error("请先更换主 Agent");
      if (approvals.some(a => a.agent === id) || entries.some(m => m.agent_id === id && m.status === "pending")) throw new Error("请先处理待审批事项");
      if (chats[id].some(m => ["queued", "streaming"].includes(m.status))
        || (task && !["completed", "failed", "cancelled"].includes(task.status))) {
        throw new Error("请先处理未完成的工作");
      }
      agents.splice(agents.indexOf(target), 1);
      sequence++;
    },
    saveSettings: unsupported, removeMemory: unsupported,
    avatarPath: () => "", pickAvatar: unsupported, cropAvatar: unsupported, discardAvatar: unsupported,
    chooseWorkspace: unsupported, chooseExecutable: unsupported, attachFiles: unsupported, attachPastedFiles: unsupported,
    openMedia: unsupported, openLocalLink: unsupported, previewMedia: unsupported,
  };
}
