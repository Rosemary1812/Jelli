import type { Agent, Message, JelliModule, Snapshot, Task } from "jelli/native";

const taskStates: Record<string, string> = {
  任务委派: "approval", 执行中: "running", 已完成: "completed", 执行失败: "failed", 已停止: "cancelled",
};
export const scenes = [
  "单个审批", "三个审批", "超长命令", "审批断线", "会话", "正在思考", "正在回复", "正在等待",
  ...Object.keys(taskStates), "文件", "交互页面",
];

const summary = "已整理好 **3 个站点** 的水温记录，平均值为 **18.6 °C**。";
const main = "demo-main", helper = "demo-helper";
const unsupported = async (): Promise<never> => { throw new Error("模拟会话不支持此操作。"); };

function message(id: string, role: string, text: string, status = "completed"): Message {
  return { id, role, text, status, editedAt: "", editHistory: [], exchangeFrom: "", exchangeTo: "", agentProse: false, at: new Date().toISOString(), replyTo: "", statusDetail: "",
    relatedAgentId: "", relatedTaskId: "", content: [] };
}

function conversation(scene: string, task: Task | undefined, pending: boolean, helperName: string): Message[] {
  const question = message("question", "user", "帮我汇总沿岸站点的水温。", scene === "正在等待" ? "queued" : "sent");
  if (scene === "正在等待") return [question];
  const answer = message("answer", "assistant", pending ? "需要你确认后才能读取观测记录。" : summary);
  if (scene === "正在思考" || scene === "正在回复") {
    answer.status = "streaming";
    answer.text = scene === "正在思考" ? "" : "已整理好 **3 个站点** 的水温记录，";
  }
  if (task) {
    answer.relatedTaskId = task.id;
    answer.relatedAgentId = helper;
    answer.text = `已将汇总工作交给${helperName}。`;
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
  const count = scene === "三个审批" ? 3 : ["单个审批", "超长命令", "审批断线", "任务委派"].includes(scene) ? 1 : 0;
  const owner = task ? helper : main;
  const files = ["观测记录.csv", "站点目录.csv", "历史水温.csv"];
  let approvals = files.slice(0, count).map((file, index) => ({
    id: "approval-" + (index + 1), taskId: task?.id ?? "", status: "pending",
    category: "", options: [], answer: "", answeredBy: "", taskRevision: task?.revision ?? 0, eventChainDepth: 0,
    method: "item/commandExecution/requestApproval",
    detail: scene === "超长命令" ? "cat " + Array.from({ length: 48 }, (_, i) => "站点-" + (i + 1) + "/观测记录.csv").join(" ") : "cat " + file,
  }));
  const chats: Record<string, Message[]> = {
    [main]: conversation(scene, task, count > 0, names.helper),
    [helper]: task ? [{ ...message("assignment", "assistant", task.result || task.error || task.goal), relatedTaskId: task.id }] : [],
  };
  const drafts = new Map<string, string>();
  let defaultAgentPermission = "ask";
  const permissions = new Map<string, string>();
  let sequence = 1, serial = 0, offline = false;
  const newId = () => "demo-" + (++serial);
  function snapshot(agentId: string): Snapshot {
    const selected = agent(agentId || mainAgentId);
    const messages = chats[selected.id];
    const mode = permissions.get(selected.id) ?? "ask";
    return {
      sequence, defaultAgentPermission, channelEnabled: false, channelPending: 0, setup: "ready", rosterId: main, mainAgentId, selectedAgentId: selected.id, messages,
      agents: agents.map(a => ({ ...a,
        lastIncomingId: chats[a.id].findLast(m => m.role === "assistant" && m.status === "completed")?.id ?? "",
        lastMessage: chats[a.id].at(-1)?.text ?? "",
        status: a.id === owner && approvals.length ? "approval" : a.id === helper && task?.status === "running" ? "running" : "idle" })),
      mainStatus: messages.some(m => m.status === "streaming") ? "running" : "idle",
      permissionMode: mode, effectivePermissionMode: mode, permissionDetail: "",
      approvals: selected.id === owner ? approvals : [],
      attention: approvals.map(a => ({ kind: "approval", agentId: owner, id: a.id, taskId: a.taskId,
        title: scene === "超长命令" ? "读取全部站点记录" : "读取" + a.detail.slice(4) })),
      tasks: task ? [task] : [], memories: [], routines: [], receivedFiles: [], activity: "", error: "", piSession: "",
      runningSessionCount: Number(task?.status === "running"), approvalSessionCount: Number(approvals.length > 0),
      queuedSessionCount: Number(messages.some(m => m.status === "queued")),
      settings: { kernel: selected.kernel, duty: selected.duty, name: selected.name, workspace: "", acpCommand: "",
        acpName: "", acpArgs: [], acpModel: "", piPath: "", codexPath: "", codexModel: "", thinkingEffort: "", provider: "", model: "" },
    };
  }
  function respond(id: string, text: string) {
    chats[id] = [...chats[id], message(newId(), "assistant", text)];
    sequence++;
  }
  return {
    newId,
    channelSetEnabled: unsupported, channelRead: unsupported, channelSend: unsupported,
    async start() { offline = false; },
    recoverSession: unsupported,
    async reconnect() { offline = false; },
    async snapshot(id) {
      if (offline) throw new Error("后台连接已断开");
      const result = snapshot(id);
      if (scene === "审批断线" && sequence === 1) { offline = true; sequence++; }
      return result;
    },
    desktopSnapshot: unsupported, threadPage: unsupported, waitForChange: unsupported,
    async notificationRoute() { return ""; },
    draft: key => drafts.get(key) ?? "",
    saveDraft(key, text) { drafts.set(key, text); },
    async flushDrafts() {},
    flushDraftsSync() {},
    async setDefaultAgentPermission(mode) { defaultAgentPermission = mode; sequence++; },
    async setPermission(id, mode) { permissions.set(id, mode); sequence++; },
    approveForSession: unsupported,
    async approve(id, request, accept) {
      if (offline || id !== owner || !approvals.some(a => a.id === request)) throw new Error("无法处理这项审批。");
      approvals = approvals.filter(a => a.id !== request);
      if (task) task = { ...task, status: accept ? "running" : "cancelled" };
      respond(id, accept ? (task ? "已获批准，正在汇总水温记录。" : "已批准本次读取。") : "你已拒绝这次请求，未读取文件。");
    },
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
    async continueTask(_, id, goal) {
      if (!task || task.id !== id || approvals.length) return unsupported();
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
    async hasOpenAiKey() { return false; }, saveOpenAiKey: unsupported, removeOpenAiKey: unsupported,
    async localEngines() { return []; }, async localUsage() { return []; },
    async discoverAgents() { return []; }, async engineModels() { return []; },
    engineMetadata: unsupported, setEngineEnabled: unsupported,
    debugEvents: unsupported, diagnoseLocalEngine: unsupported, saveLocalEngine: unsupported,
    switchEngine: unsupported, connectAgent: unsupported, completeSetup: unsupported,
    resumeGuidance: unsupported, changeSchedule: unsupported, createAssistant: unsupported,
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
      if (id === owner && approvals.length) throw new Error("请先处理待审批事项");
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
    openMedia: unsupported, previewMedia: unsupported,
  };
}
