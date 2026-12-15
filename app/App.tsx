import { Canvas, Path2D, mount, cleanup, openUrl, createAnimatedValue, Easing, reduceMotion, signal, effect, keymap, computed, List, Scroll, Text, View, type InputRef, type ListRef, type ScrollRef, type ViewRef, type ViewStyle } from "nsh";
import { Button, Dialog, Input, Popover, TextView, Tooltip } from "nsh/base";
import { currentWindow, Tray } from "nsh/desktop";
import { Personal } from "personal/native";
import { AttachmentPreview, Media } from "./Media";
import { gear16, markGithub16 } from "./vendor/octicons/paths";
import avatar from "./assets/avatar.svg";
import { mascotForAgent, type Mascot } from "./sea-mascots";
import { GenUI } from "./GenUI";
import { RoutinesSection } from "./RoutinesSection";
import { GlobalSettings, createGlobalSettings } from "./GlobalSettings";
import { kernelLabels } from "./engine-labels";
import { c, dark, row } from "./palette";
import { Avatar } from "./Avatar";
import { AgentEngineEditor, engineSummary } from "./AgentEngineEditor";
import { taskCards } from "./task-cards";
import { AgentActivity } from "./AgentActivity";
import { clockTime, dayLabel, timestamp } from "./sidebar-dates";
import { AgentLibrary } from "./AgentLibrary";
import { RunningSessionCount } from "./RunningSessionCount";
import { avatarState, type AvatarState } from "./avatar-state";

type State = Awaited<ReturnType<typeof Personal.snapshot>>;
type Agent = State["agents"][number];
type Message = State["messages"][number];
type Task = State["tasks"][number];
type Settings = State["settings"];
type Panel = "closed" | "profile" | "identity";
const defaultSettings: Settings = { thinkingEffort: "", codexModel: "", acpName: "", acpCommand: "", acpArgs: [], acpModel: "", name: "", duty: "", kernel: "", workspace: "", piPath: "pi", codexPath: "codex", provider: "", model: "" };
const permissionChoices = [
  { mode: "ask", label: "需要确认", detail: "操作需要授权时，先询问你" },
  { mode: "auto", label: "自动审批", detail: "由当前内核判断是否需要询问" },
  { mode: "full", label: "完全访问", detail: "允许执行内核支持的全部操作" },
] as const;
const permissionLabel = (mode: string | undefined) => permissionChoices.find(choice => choice.mode === mode)?.label ?? "待确认";
function PermissionShield(p: { mode?: string; color: string }) {
  const outline = new Path2D("M8 1.5 L14 3.6 V8 Q14 12 8 15 Q2 12 2 8 V3.6 Z");
  const marks = {
    ask: new Path2D("M5 8 L7 10 L11 6"),
    auto: new Path2D("M9 4.5 L6 8.5 H9.5 L7.5 12"),
    full: new Path2D("M8 5 V8.5 M8 11 V11.2"),
  };
  return <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 1.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(outline);
    if (p.mode === "ask" || p.mode === "auto" || p.mode === "full") ctx.stroke(marks[p.mode]);
  }} />;
}
const statuses: Record<string, string> = {
  guiding: "正在补充", dispatching: "正在确认接收", guided: "本轮已接收", accepted: "内核已接收，待应用",
  deferred: "暂未生效，当前回复结束后可继续", paused: "补充已保留，尚未生效", saved: "随上一条补充继续",
  unconfirmed: "接收未确认，请核查后再发送", continued: "已接续", outdated: "未包含最新补充",
  waiting: "等待协作结果", idle: "随时在这里", connecting: "正在连接", running: "正在处理", starting: "准备执行", approval: "需要你确认", stopping: "正在停止", review: "等待检查", completed: "已完成", failed: "执行失败", error: "连接有问题", cancelled: "已停止", unknown: "需要核查", queued: "等待发送", sent: "已发送", sending: "正在发送", interrupted: "已中断" };
const status = (value: string) => statuses[value] ?? value;
const canStopTask = (status: string) => ["queued", "starting", "running", "approval", "waiting"].includes(status);
const activeTask = (t: Task) => canStopTask(t.status) || t.status === "stopping";

function Action(p: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean; id?: string; icon?: string }) {
  return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={p.onPress}
    tooltip={p.icon ? <Tooltip style={{ padding: 7, borderRadius: 7, backgroundColor: c.text }}><Text style={{ fontSize: 12, color: c.paper }}>{p.label}</Text></Tooltip> : undefined}
    hoverStyle={{ backgroundColor: p.primary ? "#2956d6" : c.bubble }} focusVisibleStyle={{ borderColor: c.accent, borderWidth: 2 }}
    style={{ paddingHorizontal: p.icon ? 0 : 12, paddingVertical: p.icon ? 0 : 7, width: p.icon ? 32 : undefined, height: p.icon ? 32 : undefined, justifyContent: "center", alignItems: "center", borderRadius: 16, backgroundColor: p.primary ? c.accent : "transparent", opacity: p.disabled ? 0.35 : 1 }}>
    <Text style={{ fontSize: p.icon ? 20 : 13, color: p.primary ? "#ffffff" : c.muted }}>{p.icon ?? p.label}</Text>
  </Button>;
}
function Field(p: { id?: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string; focus?: boolean }) {
  return <View style={{ gap: 6 }}><Text style={{ fontSize: 12, color: c.muted }}>{p.label}</Text>
    <Input testID={p.id} accessibilityLabel={p.label} autoFocus={p.focus} value={p.value} onChange={e => p.onChange(e.value)} placeholder={p.placeholder}
      style={{ height: 38, paddingHorizontal: 10, fontSize: 14, color: c.text, backgroundColor: c.bubble, borderRadius: 9 }} />
  </View>;
}
type ConnectionStep = { kind: "choose" } | { kind: "connecting" } | { kind: "connected"; settings: Settings; proof: string };
function AgentSetup(p: { agentId: string; initial: Settings; migration: boolean; mascot: Mascot; refresh: () => Promise<void>; history: () => void }) {
  const id = p.agentId, initial = p.initial;
  const step = signal<ConnectionStep>({ kind: "choose" }), saving = signal(false), error = signal("");
  const detected = signal<string[] | null>(null), showOthers = signal(false), discoverError = signal("");
  const kernel = signal(""), name = signal(initial.name), command = signal(initial.acpCommand);
  const args = signal(JSON.stringify(initial.acpArgs)), customName = signal(initial.acpName);
  const piPath = signal(initial.piPath), codexPath = signal(initial.codexPath);
  let active = true, attempt = 0;
  cleanup(() => { active = false; });
  async function discover() {
    detected.set(null); discoverError.set("");
    try { const ids = await Personal.discoverAgents(id); if (active) detected.set(ids); }
    catch (e) { if (active) { discoverError.set(String(e)); detected.set([]); } }
  }
  void discover();
  const otherKernels = () => Object.keys(kernelLabels).filter(k => k !== "custom" && !detected()?.includes(k));
  const label = () => kernelLabels[kernel()] ?? kernel();
  function select(k: string) { kernel.set(k); error.set(""); }
  function choices(ids: () => string[]) {
    return <View style={{ ...row, flexWrap: "wrap" }}><Each of={ids()}>{k =>
      <Action id={`choose-${k()}`} label={kernelLabels[k()] ?? k()} primary={kernel() === k()} onPress={() => select(k())} />
    }</Each></View>;
  }
  async function finish(connected: Extract<ConnectionStep, { kind: "connected" }>) {
    if (saving()) return;
    saving.set(true); error.set("");
    try {
      await Personal.completeSetup(id, { ...connected.settings, name: p.migration ? initial.name : name().trim() }, connected.proof);
      if (active) await p.refresh();
    } catch (e) {
      if (active) { step.set({ kind: "choose" }); error.set(String(e)); }
    } finally { if (active) saving.set(false); }
  }
  async function connect() {
    if (!kernel() || step().kind !== "choose") return;
    const currentAttempt = ++attempt;
    error.set("");
    try {
      const acpArgs: unknown = kernel() === "custom" ? JSON.parse(args()) : initial.acpArgs;
      if (!Array.isArray(acpArgs) || !acpArgs.every((arg: unknown) => typeof arg === "string")) throw new Error("启动参数需要填写 JSON 字符串数组");
      const settings: Settings = { ...initial, kernel: kernel(), workspace: initial.workspace, acpModel: "", acpArgs, acpName: customName().trim(), acpCommand: command().trim(), codexPath: codexPath().trim(), piPath: piPath().trim() };
      step.set({ kind: "connecting" });
      const proof = await Personal.connectAgent(id, settings);
      if (!active || attempt !== currentAttempt) return;
      const connected: ConnectionStep = { kind: "connected", settings, proof };
      step.set(connected);
      if (p.migration) await finish(connected);
    } catch (e) { if (active && attempt === currentAttempt) { step.set({ kind: "choose" }); error.set(String(e)); } }
  }
  function back() { ++attempt; step.set({ kind: "choose" }); error.set(""); }
  return <Scroll testID="agent-setup" style={{ flex: 1, backgroundColor: c.paper }} contentStyle={{ alignItems: "center", paddingHorizontal: 22, paddingTop: 56, paddingBottom: 36 }}>
    <View style={{ width: "100%", maxWidth: 480, gap: 20 }}>
      <View style={{ gap: 12, alignItems: "flex-start" }}>
        <Avatar size={64} mascot={p.mascot} state="idle" static />
        <Text style={{ fontSize: 26, fontWeight: "600", color: c.text }}>{p.migration ? `为${initial.name}更换本地 Agent` : step().kind === "connected" ? "给你的第一个助手起个名字" : "连接你的第一个本地 Agent"}</Text>
        <Text style={{ fontSize: 14, lineHeight: 21, color: c.muted }}>{p.migration ? "原来的 Wuu 内核已移除。选择新连接后，这位助手会带着原有的聊天、记忆和事项继续工作。" : step().kind === "connected" ? `${label()} 已连接。以后你会在侧栏和聊天里看到这个名字。` : "选择你在这台 Mac 上安装并登录的 Agent，Tidepool 会检查连接。"}</Text>
      </View>
      <If when={step().kind === "choose"}><View style={{ gap: 16, padding: 18, borderWidth: 1, borderRadius: 16, borderColor: c.line, backgroundColor: c.card }}>
        <If when={detected() === null} else={<View style={{ gap: 8 }}>
          <Text style={{ fontSize: 13, color: c.muted }}>{detected()?.length ? "在此 Mac 上找到" : "未检测到本地 Agent。安装后可重新检测，或从下方手动选择。"}</Text>
          {choices(() => detected() ?? [])}
        </View>}><Text style={{ fontSize: 13, color: c.muted }}>正在检测本地 Agent…</Text></If>
        <If when={discoverError()}><Text style={{ color: c.muted, fontSize: 12 }}>{discoverError()}</Text></If>
        <View style={{ ...row, flexWrap: "wrap" }}>
          <Action label="重新检测" disabled={detected() === null} onPress={() => { void discover(); }} />
          <Action label={showOthers() ? "收起其他 Agent" : "选择其他 Agent"} onPress={() => showOthers.set(!showOthers())} />
          <Action id="choose-custom" label={kernelLabels.custom} primary={kernel() === "custom"} onPress={() => select("custom")} />
        </View>
        <If when={showOthers()}>{choices(otherKernels)}</If>
        <If when={kernel() === "custom"}><View style={{ gap: 10 }}>
          <Field label="ACP 名称" value={customName()} onChange={customName.set} />
          <Field label="可执行文件" value={command()} onChange={command.set} />
          <Field label="启动参数（JSON 数组）" value={args()} onChange={args.set} />
        </View></If>
        <If when={kernel() === "pi"}><Field label="Pi 程序路径" value={piPath()} onChange={piPath.set} /></If>
        <If when={kernel() === "codex"}><Field label="Codex 程序路径" value={codexPath()} onChange={codexPath.set} /></If>
        <Action id="connect-agent" label={kernel() ? `连接 ${label()}` : "连接所选 Agent"} primary disabled={!kernel()} onPress={() => { void connect(); }} />
      </View></If>
      <If when={step().kind === "connecting"}><View style={{ gap: 10 }}><Text style={{ fontSize: 14, color: c.text }}>{`正在连接 ${label()}…`}</Text><Action label="返回选择" onPress={back} /></View></If>
      <If when={step().kind === "connected" && !p.migration}><View style={{ gap: 15 }}>
        <Field label="助手名字" focus value={name()} onChange={name.set} />
        <Action id="finish-setup" label={saving() ? "正在保存…" : "开始对话"} primary disabled={saving() || !name().trim()} onPress={() => { const value = step(); if (value.kind === "connected") void finish(value); }} />
        <Action label="重新选择 Agent" disabled={saving()} onPress={back} />
      </View></If>
      <If when={error()}><View selectable><Text style={{ color: "#b45147", fontSize: 13, lineHeight: 20 }}>{error()}</Text></View></If>
      <If when={p.migration}><Action label="返回聊天历史" disabled={saving()} onPress={p.history} /></If>
    </View>
  </Scroll>;
}
type WindowSize = { width: number; height: number };
function centeredDialog(viewport: WindowSize, preferredWidth: number, preferredHeight: number): ViewStyle {
  const width = Math.min(preferredWidth, viewport.width - 32);
  const height = Math.min(preferredHeight, viewport.height - 32);
  return { position: "absolute", left: (viewport.width - width) / 2, top: (viewport.height - height) / 2, width, height, padding: 24, gap: 18, borderRadius: 24, backgroundColor: c.card };
}
function EngineSummary(p: { value: Settings; open: () => void }) {
  return <View testID="settings-panel" style={{ alignItems: "center", maxWidth: "100%" }}>
    <Button testID="engine-settings" accessibilityLabel={`运行引擎 · ${engineSummary(p.value)}`} onPress={p.open}
      hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
      style={{ ...row, maxWidth: "100%", minHeight: 28, paddingHorizontal: 10, borderRadius: 8 }}>
      <Text style={{ flexShrink: 1, fontSize: 13, color: c.muted, numberOfLines: 1 }}>{engineSummary(p.value)}</Text>
      <Text style={{ fontSize: 16, color: c.muted }}>›</Text>
    </Button>
  </View>;
}
function IdentityEditor(p: { viewport: WindowSize; value: Settings; mascot: Mascot; save: (name: string) => Promise<void>; close: () => void }) {
  const name = signal(p.value.name), saving = signal(false), error = signal("");
  async function save() {
    if (saving()) return;
    saving.set(true); error.set("");
    try { await p.save(name().trim() || p.value.name); p.close(); }
    catch (e) { error.set(String(e)); } finally { saving.set(false); }
  }
  return <Dialog testID="settings-panel" accessibilityLabel="编辑助手" onOpenChange={e => { if (!e.open) p.close(); }} backdropStyle={{ backgroundColor: "#00000025" }}
    style={centeredDialog(p.viewport, 360, 310)}>
    <View style={row}><Text style={{ flex: 1, fontSize: 18, fontWeight: "600", color: c.text }}>Agent 身份</Text><Action label="关闭设置" icon="×" onPress={p.close} /></View>
    <Scroll style={{ flex: 1 }} contentStyle={{ gap: 16 }}>
      <View style={{ alignItems: "center", paddingBottom: 8 }}><Avatar mascot={p.mascot} size={80} state="idle" static /></View>
      <Field label="名字" focus value={name()} onChange={name.set} />
      <If when={error()}><Text style={{ fontSize: 13, color: "#b45147" }}>{error()}</Text></If>
    </Scroll>
    <View style={{ ...row, justifyContent: "flex-end" }}>
      <Action label={saving() ? "正在保存…" : "保存"} primary disabled={saving()} onPress={() => { void save(); }} />
    </View>
  </Dialog>;
}
function App() {
  const mainAgentId = signal("");
  const appSettings = createGlobalSettings();
  const engineOpen = signal(false);
  const compact = signal(false), searchOpen = signal(false), searchQuery = signal("");
  const migrating = signal(false);
  const agentId = signal(""), rosterOpen = signal(false), roster = signal<State["agents"]>([]);
  const state = signal<State | null>(null), notice = signal(""), connectionError = signal(""), panel = signal<Panel>("closed"), selected = signal("");
  const draft = signal(""), reply = signal<Message | null>(null), replyDraft = signal(""), sending = signal(false), followup = signal("");
  const profileTab = signal<"activity" | "library">("activity");
  const viewport = signal({ width: 1000, height: 780 }), composing = signal(false), avatarFocused = signal(false);
  const avatarActivity = computed(() => avatarState(state(), sending(), Boolean(connectionError())));
  let list: ListRef | undefined, replyList: ScrollRef | undefined, mainInput: InputRef | undefined, replyInput: InputRef | undefined;
  // A virtualized row mounted later while browsing history should appear at rest.
  const arrivals = new Set<string>();
  let arrivalTime = 0;
  const startupError = signal("");
  let mounted = true, polling = false, started = false, starting = false;
  const window = currentWindow();
  window.set({ title: "Tidepool", titleBar: { style: "hidden", height: 42 } });
  window.on("closePress", () => window.hide());
  window.focus();
  Tray.set({ icon: avatar, tooltip: "Tidepool", onClick: () => window.focus(), menu: [{ label: "打开 Tidepool", onSelect: () => window.focus() }, { label: "停止当前 Agent", onSelect: () => { void act(() => Personal.stop(agentId())); } }, { label: "退出客户端（后台继续）", role: "quit" }] });
  cleanup(() => { mounted = false; Tray.set(null); });
  async function refresh() {
    if (!started || polling) return;
    polling = true;
    try { const requested = agentId();
      const next = await Personal.snapshot(requested);
      if (mounted && requested === agentId() && !(state()?.selectedAgentId === requested && next.sequence < (state()?.sequence ?? 0))) {
        mainAgentId.set(next.mainAgentId);
        if (next.sequence !== state()?.sequence) roster.set([...next.agents].sort((a, b) => Number(b.id === next.mainAgentId) - Number(a.id === next.mainAgentId)));
        if (next.selectedAgentId !== state()?.selectedAgentId) {
          agentId.set(next.selectedAgentId); draft.set(Personal.draft(next.selectedAgentId));
        }
        const previous = state();
        if (next.sequence !== previous?.sequence || next.selectedAgentId !== previous?.selectedAgentId || next.runningSessionCount !== previous?.runningSessionCount) {
          arrivals.clear();
          if (previous?.selectedAgentId === next.selectedAgentId && !reduceMotion()) {
            arrivalTime = Date.now();
            const existing = new Set(previous.messages.map(m => m.id));
            for (const m of next.messages) {
              if (!existing.has(m.id) && (!m.replyTo || m.replyTo === reply()?.id)) arrivals.add(m.id);
            }
          }
          state.set(next);
        }
        connectionError.set("");
        if (!sending()) {
          const route = await Personal.notificationRoute();
          if (route && mounted) {
            const target = JSON.parse(route) as { agent: string; message: string };
            const snapshot = await Personal.snapshot(target.agent);
            openAgent(target.agent);
            state.set(snapshot);
            revealMessage(target.agent, target.message);
            window.focus();
          }
        }
      }
    }
    catch (e) { if (mounted) connectionError.set(String(e)); } finally { polling = false; }
  }
  async function act(work: () => Promise<void>) { notice.set(""); try { await work(); await refresh(); } catch (e) { notice.set(String(e)); } }
  async function start() {
    if (starting) return;
    starting = true; startupError.set("");
    try { await Personal.start(); if (mounted) { started = true; await refresh(); } }
    catch (e) { if (mounted) startupError.set(String(e)); }
    finally { starting = false; }
  }
  void start();
  const timer = setInterval(() => { void refresh(); }, 350); cleanup(() => clearInterval(timer));
  effect(() => {
    if (engineOpen() || appSettings.section() || composing() || (!searchOpen() && !reply() && panel() === "closed")) return;
    return keymap.bind("escape", () => {
      if (searchOpen()) closeSearch();
      else if (reply()) closeReply();
      else closePanel();
    }, { when: "always" });
  });
  cleanup(keymap.bind("mod+k", () => { if (!appSettings.section() && !composing()) { if (searchOpen()) closeSearch(); else searchOpen.set(true); } }, { when: "always" }));
  const threadOffset = createAnimatedValue(0);
  let sourceTop: number | undefined, followThreadEnd = true;
  const transcriptTop = signal(116);
  const chatColumn = signal({ x: 0, width: 640 });
  const width = () => viewport().width >= 1024 ? 768 : 640;
  const busy = () => ["running", "stopping"].includes(state()?.mainStatus ?? "");
  const runningCount = () => connectionError() ? 0 : state()?.runningSessionCount ?? 0;
  const messages = () => state()?.messages.filter(m => m.text || m.content?.length || m.status === "streaming") ?? [];
  const cards = computed(() => taskCards(state()));
  const byId = computed(() => new Map(messages().map(m => [m.id, m])));
  // Consecutive replies to one message share the same inline excerpt.
  const excerpts = computed(() => {
    const timeline = messages(), roots = byId();
    return new Map(timeline.flatMap((m, i) => {
      const original = roots.get(m.replyTo);
      return original && timeline[i - 1]?.replyTo !== m.replyTo ? [[m.id, original] as const] : [];
    }));
  });
  const replies = () => messages().filter(m => m.replyTo === reply()?.id);
  const tasks = () => [...(state()?.tasks ?? [])].reverse();
  const task = () => tasks().find(t => t.id === selected());
  const agentMascot = (id: string) => mascotForAgent(id, mainAgentId());
  const duplicateAttention = computed(() => {
    const seen = new Set<string>(), duplicates = new Set<string>();
    for (const item of state()?.attention ?? []) {
      const key = JSON.stringify([item.agentId, item.title]);
      if (seen.has(key)) duplicates.add(key);
      seen.add(key);
    }
    return duplicates;
  });
  function attentionTitle(item: State["attention"][number]) {
    return duplicateAttention().has(JSON.stringify([item.agentId, item.title]))
      ? `${item.title} · ${item.id.slice(-6)}` : item.title;
  }
  const focusedApproval = signal("");
  let navigation = 0;
  const deciding = signal<string[]>([]);
  const approvalRefs = new Map<string, ViewRef>();
  async function locateAttention(item: State["attention"][number]) {
    if (sending()) return;
    const origin = agentId(), ticket = ++navigation;
    try {
      const latest = await Personal.snapshot(item.agentId);
      if (!mounted || sending() || ticket !== navigation || agentId() !== origin) return;
      const current = state();
      const snapshot = current?.selectedAgentId === item.agentId && current.sequence > latest.sequence ? current : latest;
      const valid = item.kind === "approval"
        ? snapshot.approvals.some(a => a.id === item.id && a.status === "pending")
        : snapshot.tasks.some(t => t.id === item.id && t.status === "unknown");
      if (!valid) { notice.set("这项待办已处理"); await refresh(); return; }
      openAgent(item.agentId);
      const focusTicket = navigation;
      state.set(snapshot);
      reply.set(null);
      if (item.kind === "task") { openActivity(item.id); return; }
      panel.set("closed"); focusedApproval.set(item.id);
      setTimeout(() => {
        if (focusTicket === navigation && agentId() === item.agentId) {
          const card = approvalRefs.get(item.id);
          card?.reveal({ vertical: "nearest", animated: false });
          card?.focus();
        }
      }, 0);
    } catch (e) { if (ticket === navigation) notice.set(String(e)); }
  }
  async function decide(id: string, accept: boolean) {
    const owner = agentId();
    if (connectionError() || deciding().includes(id)) return;
    deciding.set([...deciding(), id]);
    try { await act(() => Personal.approve(owner, id, accept)); }
    finally { deciding.set(deciding().filter(key => key !== id)); }
  }
  function openAgent(id: string) {
    if (sending()) return;
    navigation++; focusedApproval.set("");
    rosterOpen.set(false); searchOpen.set(false); searchQuery.set("");
    if (agentId() === id) return;
    engineOpen.set(false); migrating.set(false); agentId.set(id); state.set(null); draft.set(Personal.draft(id)); reply.set(null);
    panel.set("closed"); selected.set(""); notice.set(""); void refresh();
  }
  function closeSearch() { searchNavigation++; searchOpen.set(false); }
  function rosterState(a: Agent): AvatarState {
    if (a.id === agentId()) return avatarActivity();
    if (a.status === "running") return "working";
    if (a.status === "approval") return "waiting";
    if (a.status === "error" || a.status === "failed") return "failed";
    if (a.status === "connecting" || a.status === "starting") return "queued";
    if (a.status === "stopping") return "interrupted";
    return "idle";
  }
  const preview = (a: Agent) => a.status !== "idle" ? (a.activity || status(a.status)) : (a.lastMessage || status(a.status));
  type Hit = Awaited<ReturnType<typeof Personal.workspaceSearch>>[number];
  const searchGroups = [
    ["agent", "Agent"], ["message", "历史消息"], ["task", "事项"], ["file", "文件"],
  ] as const;
  const results = signal<Hit[]>([]), searchError = signal(""), loadingSearch = signal(false);
  const selectedHit = signal(""), highlightedMessage = signal("");
  const hitKey = (h: Hit) => JSON.stringify([h.kind, h.agentId, h.id]);
  function hitContext(hit: Hit) {
    if (hit.kind === "file" || hit.kind === "message") {
      const at = timestamp(hit.context);
      return at === undefined ? "" : `${dayLabel(at)} ${clockTime(at)}`;
    }
    return hit.context === hit.title ? "" : hit.context;
  }
  const hitIndex = () => Math.max(0, results().findIndex(h => hitKey(h) === selectedHit()));
  const searchRevision = computed(() => state()?.sequence);
  let searchList: ListRef | undefined, searchNavigation = 0;
  let lastQuery: string | undefined;
  effect(() => {
    if (!searchOpen()) return;
    const query = searchQuery();
    searchRevision();
    let live = true;
    if (lastQuery !== query) { results.set([]); selectedHit.set(""); }
    lastQuery = query;
    loadingSearch.set(true); searchError.set("");
    const timer = setTimeout(async () => {
      try {
        const found = await Personal.workspaceSearch(query);
        if (live) results.set(searchGroups.flatMap(([kind]) => found.filter(h => h.kind === kind)));
      } catch (e) { if (live) { results.set([]); searchError.set(String(e)); } }
      finally { if (live) loadingSearch.set(false); }
    }, 60);
    return () => { live = false; clearTimeout(timer); };
  });
  function restoreSearchList(ref: ListRef) {
    searchList = ref;
    const index = hitIndex();
    if (index > 0) ref.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
  }
  function moveHit(delta: number) {
    const index = Math.max(0, Math.min(results().length - 1, hitIndex() + delta));
    const hit = results()[index];
    if (hit) { selectedHit.set(hitKey(hit)); searchList?.scrollToIndex({ index, animated: false, viewPosition: 0.5 }); }
  }
  effect(() => {
    if (!searchOpen() || composing()) return;
    const up = keymap.bind("up", () => moveHit(-1), { when: "always" });
    const down = keymap.bind("down", () => moveHit(1), { when: "always" });
    return () => { up(); down(); };
  });
  function revealMessage(owner: string, id: string) {
    reply.set(null); panel.set("closed"); highlightedMessage.set(id);
    const navigation = searchNavigation;
    setTimeout(() => {
      if (navigation !== searchNavigation || agentId() !== owner) return;
      const index = messages().findIndex(m => m.id === id);
      if (index >= 0) list?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
    }, 0);
  }
  async function openHit(hit: Hit | undefined) {
    if (!hit || composing() || sending()) return;
    selectedHit.set(hitKey(hit));
    const ticket = ++searchNavigation, query = searchQuery(), owner = agentId();
    const current = () => ticket === searchNavigation && searchOpen() && query === searchQuery() && owner === agentId() && !sending();
    try {
      if (hit.kind === "file") {
        const latest = await Personal.workspaceSearch(query);
        if (!current()) return;
        if (!latest.some(h => hitKey(h) === hitKey(hit))) throw new Error("这份文件已移除");
        await Personal.previewMedia(hit.id);
        return;
      }
      const next = await Personal.snapshot(hit.agentId);
      if (!current()) return;
      if (hit.kind === "message" && !next.messages.some(m => m.id === hit.id)
        || hit.kind === "task" && !next.tasks.some(t => t.id === hit.id)) throw new Error("这条结果已移除");
      openAgent(hit.agentId);
      searchQuery.set(query);
      state.set(next);
      if (hit.kind === "agent") { reply.set(null); panel.set("closed"); }
      if (hit.kind === "task") { reply.set(null); openActivity(hit.id); }
      if (hit.kind === "message") revealMessage(hit.agentId, hit.id);
    } catch (e) { if (current()) searchError.set(String(e)); }
  }
  function SidebarIcon(p: { kind: "search" | "collapse" | "settings" | "github"; label: string; onPress: () => void }) {
    const paths = { search: "M16 10a6 6 0 1 1-12 0a6 6 0 0 1 12 0M14.5 14.5L20 20", collapse: "M4 5h16v14H4ZM9 5v14", settings: gear16, github: markGithub16 };
    const path = new Path2D(paths[p.kind]);
    const footer = p.kind === "settings" || p.kind === "github";
    const size = p.kind === "settings" ? 19 : p.kind === "github" ? 17 : 22;
    return <Button accessibilityLabel={p.label} onPress={p.onPress} tooltip={<Tooltip><Text>{p.label}</Text></Tooltip>} hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 2, borderColor: c.accent }} style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: p.kind === "search" ? c.card : "transparent" }}>
      <Canvas style={{ width: size, height: size }} draw={cx => {
        if (footer) {
          cx.fillStyle = dark() ? "#B8B6BE" : "#65636B";
          cx.scale(size / 16, size / 16);
          cx.fill(path);
        } else {
          cx.strokeStyle = c.text;
          cx.lineWidth = 1.6;
          cx.stroke(path);
        }
      }} />
    </Button>;
  }
  function AgentEntry(p: { agent: () => Agent; pinned?: boolean; result?: boolean }) {
    const small = () => compact() && !p.result;
    const nameClipped = signal(false), previewClipped = signal(false);
    return <Button testID={`${p.result ? "search-agent" : "agent"}-${p.agent().name}`} accessibilityLabel={`打开 ${p.agent().name}`} onPress={() => openAgent(p.agent().id)}
      tooltip={small() || nameClipped() || previewClipped() ? <Tooltip><Text>{p.agent().name} · {preview(p.agent())}</Text></Tooltip> : undefined}
      hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 2, borderColor: c.accent }}
      style={{ flexDirection: p.pinned || small() ? "column" : "row", alignItems: "center", gap: 9, padding: small() ? 6 : 10, minHeight: small() ? 58 : 66, borderRadius: 16, backgroundColor: agentId() === p.agent().id ? c.bubble : "transparent", alignSelf: p.pinned ? "center" : "stretch", width: p.pinned ? (small() ? 58 : 108) : undefined }}>
      <Avatar id={`roster-avatar-${p.agent().id}`} name={p.agent().name} mascot={agentMascot(p.agent().id)} size={p.pinned && !small() ? 64 : 42} state={rosterState(p.agent())} static={rosterState(p.agent()) === "idle"} />
      <If when={!small()}><View style={{ flex: p.pinned ? undefined : 1, gap: 4 }}>
        <Text onTextLayout={e => nameClipped.set(e.lines[0]?.text !== p.agent().name)} style={{ color: c.text, fontSize: p.pinned ? 14 : 15, fontWeight: "500", numberOfLines: 1 }}>{p.agent().name}</Text>
        <If when={!p.pinned}><Text onTextLayout={e => previewClipped.set(e.lines[0]?.text !== preview(p.agent()))} style={{ color: c.muted, fontSize: 13, numberOfLines: 1 }}>{preview(p.agent())}</Text></If>
      </View></If>
    </Button>;
  }
  function agentName(id: string | undefined) {
    return state()?.agents.find(a => a.id === id)?.name;
  }
  function openActivity(taskId = "") {
    profileTab.set("activity");
    selected.set(taskId);
    if (taskId) followup.set(Personal.draft(`task-${taskId}`));
    panel.set("profile");
  }
  function closePanel() { panel.set("closed"); selected.set(""); mainInput?.focus(); }
  function closeReply() { arrivals.clear(); reply.set(null); mainInput?.focus(); }
  async function quote(m: Message, anchor: ViewRef | undefined) {
    const root = byId().get(m.replyTo) ?? m, owner = agentId();
    const origin = reduceMotion() ? undefined : await anchor?.measure();
    if (owner !== agentId()) return;
    sourceTop = origin?.pagePosition.y;
    followThreadEnd = true;
    threadOffset.set(0);
    panel.set("closed"); replyDraft.set(Personal.draft(root.id)); reply.set(root);
  }
  function edit(value: string, inReply = false) {
    const key = inReply ? reply()?.id : agentId();
    if (!key) return;
    if (inReply) replyDraft.set(value); else draft.set(value);
    try { Personal.saveDraft(key, value); } catch (e) { notice.set(String(e)); }
  }
  const savingPermission = signal(false);
  async function send(inReply = false) {
    const original = inReply ? replyDraft() : draft(), value = original.trim(), key = inReply ? reply()?.id : agentId();
    if (!key || !value || savingPermission() || sending() || state()?.setup !== "ready") return;
    sending.set(true); notice.set("");
    try {
      await Personal.send(agentId(), Personal.newId(), value, inReply ? key : "");
      if (Personal.draft(key) === original) { Personal.saveDraft(key, ""); if (!inReply) draft.set(""); else if (reply()?.id === key) replyDraft.set(""); }
      await refresh();
      if (inReply) { replyList?.scrollToEnd({ animated: !reduceMotion() }); replyInput?.focus(); }
      else { list?.scrollToEnd({ animated: !reduceMotion() }); mainInput?.focus(); }
    } catch (e) { notice.set(String(e)); } finally { sending.set(false); }
  }
  async function attach(inReply: boolean) {
    const key = inReply ? reply()?.id : agentId();
    if (!key) return;
    await act(async () => {
      const files = await Personal.attachFiles();
      if (!files) return;
      const value = `${Personal.draft(key)}\n\n${files}`.trim();
      Personal.saveDraft(key, value);
      if (!inReply && key === agentId()) draft.set(value); else if (reply()?.id === key) replyDraft.set(value);
    });
  }
  function MessageRow(p: { message: () => Message; thread?: boolean }) {
    let anchor: ViewRef | undefined;
    const hovered = signal(false);
    const user = () => p.message().role === "user";
    const count = () => messages().filter(m => m.replyTo === p.message().id).length;
    const source = () => p.thread ? undefined : excerpts().get(p.message().id);
    const card = () => cards().get(p.message().id);
    const previewingFile = signal(false), previewError = signal("");
    async function previewFile(path: string) {
      if (previewingFile()) return;
      previewError.set(""); previewingFile.set(true);
      try { await Personal.previewMedia(path); } catch (e) { previewError.set(String(e)); }
      finally { previewingFile.set(false); }
    }
    const entering = arrivals.delete(p.message().id) && Date.now() - arrivalTime < 350;
    const lift = entering ? createAnimatedValue(9) : undefined;
    let started = false;
    const pending = () => !["sent", "streaming"].includes(p.message().status);
    return <View testID={`message-${p.message().id}`} style={{ width: "100%", maxWidth: width(), alignSelf: "center", backgroundColor: highlightedMessage() === p.message().id ? c.card : "transparent", paddingHorizontal: 20, paddingVertical: 7, alignItems: user() ? "flex-end" : "flex-start" }}>
      <If when={source()}><View style={{ alignSelf: source()?.role === "user" ? "flex-end" : "flex-start", maxWidth: "88%" }}>
        <Button ref={ref => { anchor = ref; }} testID={`quote-${p.message().id}`} accessibilityLabel="查看引用对话" onPress={() => { void quote(p.message(), anchor); }}
          style={{ borderWidth: 1, borderColor: c.line, borderRadius: 15, paddingHorizontal: 12, paddingVertical: 5 }} focusVisibleStyle={{ borderColor: c.accent }}>
          <Text style={{ fontSize: 13, lineHeight: 17, color: c.muted, numberOfLines: 2 }}>{source()?.text}</Text>
        </Button>
        <View style={{ alignSelf: source()?.role === "user" ? "flex-end" : "flex-start", width: 18, height: 11, marginHorizontal: 12, borderBottomWidth: 2, borderColor: c.line,
          ...(source()?.role === "user" ? { borderRightWidth: 2, borderBottomRightRadius: 10 } : { borderLeftWidth: 2, borderBottomLeftRadius: 10 }) }} />
      </View></If>
      <View onMouseEnter={() => hovered.set(true)} onMouseLeave={() => hovered.set(false)} style={{ ...row, width: "100%", justifyContent: user() ? "flex-end" : "flex-start", gap: 8 }}>
      <View ref={ref => { if (!source()) anchor = ref; }} onLayout={() => {
        if (!lift || started) return;
        started = true;
        if (reduceMotion()) lift.set(0);
        else lift.timing(0, { duration: 220, easing: Easing.out(Easing.cubic) });
      }} style={{ transform: lift ? [{ translateY: lift }] : undefined, maxWidth: "88%", paddingHorizontal: 16, paddingVertical: 9, borderRadius: 22, backgroundColor: user() ? c.accent : c.bubble }}>
        <If when={p.message().text} else={<Text style={{ color: c.muted, fontSize: 15 }}>正在想…</Text>}>
          <If when={user()} else={<TextView markdown={p.message().text} options={{ streaming: p.message().status === "streaming" }} selectable styles={{ root: { color: c.text, fontSize: appSettings.fontSize(), lineHeight: appSettings.fontSize() + 6 } }} />}>
            <View selectable><Text style={{ fontSize: appSettings.fontSize(), lineHeight: appSettings.fontSize() + 6, color: "#ffffff" }}>{p.message().text}</Text></View>
          </If>
        </If>
      </View>
      <If when={!p.thread && !user()}><Button testID={`reply-${p.message().id}`} accessibilityLabel="引用回复" onPress={() => { void quote(p.message(), anchor); }}
        style={{ width: 28, height: 28, justifyContent: "center", alignItems: "center", borderRadius: 14, opacity: hovered() ? 1 : 0 }}
        focusVisibleStyle={{ opacity: 1, backgroundColor: c.bubble, borderWidth: 1, borderColor: c.accent }} hoverStyle={{ opacity: 1, backgroundColor: c.bubble }}>
        <Canvas style={{ width: 16, height: 16 }} draw={ctx => { ctx.strokeStyle = c.text; ctx.lineWidth = 1.4; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.beginPath(); ctx.moveTo(13, 3); ctx.lineTo(13, 7); ctx.quadraticCurveTo(13, 9, 11, 9); ctx.lineTo(3, 9); ctx.moveTo(6, 6); ctx.lineTo(3, 9); ctx.lineTo(6, 12); ctx.stroke(); }} />
      </Button></If>
      </View>
      <Each of={p.message().content ?? []}>{content => <If when={content().kind === "ui"} else={<Media content={content()} />}><GenUI content={content} /></If>}</Each>
      <If when={card()} else={<View style={row}>
        <If when={p.message().relatedAgentId}><Action label={agentName(p.message().relatedAgentId) ?? "打开 Agent"} onPress={() => openAgent(p.message().relatedAgentId)} /></If>
        <If when={p.message().relatedTaskId && tasks().some(t => t.id === p.message().relatedTaskId)}><Action label="查看事项" onPress={() => openActivity(p.message().relatedTaskId)} /></If>
      </View>}>{current =>
        <View testID={`task-card-${current().task.id}`} style={{ alignSelf: "flex-start", maxWidth: "92%", minWidth: 180, marginTop: 6, padding: 12, gap: 6, borderRadius: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.card }}>
          <Button accessibilityLabel={`查看事项 · ${current().task.title}`} onPress={() => openActivity(current().task.id)}>
            <Text style={{ fontSize: 14, fontWeight: "600", color: c.text }}>{current().task.title} ›</Text>
          </Button>
          <View style={row}>
            <Button accessibilityLabel={`打开 ${agentName(current().task.assigneeId) ?? "执行者"}`} onPress={() => openAgent(current().task.assigneeId)}>
              <Text style={{ fontSize: 12, color: c.muted }}>{agentName(current().task.assigneeId) ?? "执行者"}</Text>
            </Button>
            <Text style={{ fontSize: 12, color: c.muted }}>· {status(current().approvals.length ? "approval" : current().task.status)}</Text>
          </View>
          <Each of={current().approvals} key={a => a.id}>{a => <Action label={`查看审批 · ${a().title}`} onPress={() => { void locateAttention(a()); }} />}</Each>
          <Each of={current().files} key={f => f.path}>{f => <Action label={`预览 ${f().name}`} disabled={previewingFile()} onPress={() => { void previewFile(f().path); }} />}</Each>
          <If when={previewError()}><Text style={{ color: c.muted, fontSize: 12 }}>{previewError()}</Text></If>
        </View>
      }</If>
      <If when={(!p.thread && count() > 0) || pending()}><View style={{ ...row, gap: 6, marginTop: 5, paddingHorizontal: 4 }}>
        <If when={!p.thread && count() > 0}><Button testID={`thread-${p.message().id}`} accessibilityLabel={`${count()} 条回复`} onPress={() => { void quote(p.message(), anchor); }}
          style={{ minHeight: 28, minWidth: 28, paddingHorizontal: 6, justifyContent: "center", alignItems: "center", borderRadius: 8 }}
          focusVisibleStyle={{ backgroundColor: c.bubble, borderWidth: 1, borderColor: c.accent }} hoverStyle={{ backgroundColor: c.bubble }}>
          <Text style={{ fontSize: 12, color: dark() ? "#91b2ff" : c.accent }}>{count()} 条回复</Text>
        </Button></If>
        <If when={pending()}><Text style={{ fontSize: 11, color: c.muted }}>{status(p.message().status)}</Text></If>
        <If when={p.message().status === "paused"}>
          <Action id={`resume-${p.message().id}`} label="继续补充" disabled={busy() || submitting()}
            onPress={() => { void act(() => Personal.resumeGuidance(agentId(), p.message().id)); }} />
        </If>
      </View></If>
    </View>;
  }
  function Composer(p: { inReply?: boolean }) {
    const height = signal(22);
    const menuFor = signal("");
    const toggleId = p.inReply ? "reply-permission" : "permission";
    const open = () => Boolean(agentId()) && menuFor() === agentId();
    const activeMode = () => state()?.effectivePermissionMode || state()?.permissionMode;
    const selectedTint = () => dark() ? "#273655" : "#edf2ff";
    async function selectPermission(mode: typeof permissionChoices[number]["mode"]) {
      if (savingPermission()) return;
      const id = agentId();
      savingPermission.set(true);
      try {
        await act(async () => {
          await Personal.setPermission(id, mode);
          menuFor.set("");
        });
      } finally { savingPermission.set(false); }
    }
    const hasDraft = () => Boolean((p.inReply ? replyDraft() : draft()).trim());
    const stopping = () => state()?.mainStatus === "stopping";
    return <View style={{ width: "100%", maxWidth: width(), alignSelf: "center", paddingHorizontal: 20, paddingBottom: 18, paddingTop: 8 }}>
      <If when={state()?.setup === "ready" && !p.inReply && !reply() && panel() !== "profile" && (busy() || tasks().some(activeTask))}>
        <View style={{ alignSelf: "flex-start" }}><Action label="查看进展" onPress={() => openActivity()} /></View>
      </If>
      <Scroll style={{ maxHeight: 180 }}><AttachmentPreview text={p.inReply ? replyDraft() : draft()} /></Scroll>
      <If when={(panel() !== "profile" || profileTab() !== "activity") && Boolean(p.inReply) === Boolean(reply())}><RunningSessionCount count={runningCount()} placement="composer" /></If>
      <View style={{ ...row, gap: 4, padding: 7, borderWidth: 1, borderColor: c.line, borderRadius: 27, backgroundColor: c.card, alignItems: "flex-end" }}>
        <Action label="添加文件" icon="＋" onPress={() => { void attach(Boolean(p.inReply)); }} />
        <Input ref={ref => { if (p.inReply) replyInput = ref; else mainInput = ref; }} autoFocus accessibilityLabel={p.inReply ? "引用回复内容" : `给${state()?.settings.name ?? ""}发消息`}
          testID={p.inReply ? "reply-input" : "composer"} value={p.inReply ? replyDraft() : draft()} onChange={e => edit(e.value, p.inReply)} placeholder={p.inReply ? "回复这条消息…" : "发消息…"}
          onCompositionChange={e => composing.set(e.composing)} multiline submitBehavior="submit" onSubmit={() => { void send(p.inReply); }} onContentSizeChange={e => height.set(Math.max(22, Math.min(132, e.size.height)))}
          style={{ flex: 1, height: Math.max(height(), appSettings.fontSize() + 6) + 10, paddingHorizontal: 4, paddingVertical: 5, fontSize: appSettings.fontSize(), lineHeight: appSettings.fontSize() + 6, color: c.text, placeholderColor: c.muted }} />
        <If when={state()?.setup === "ready"}>
          <Popover open={open()} onOpenChange={e => menuFor.set(e.open ? agentId() : "")}
            placement="top" align="end" offset={8} margin={8}
            trigger={<Button testID={toggleId} accessibilityLabel={`对话权限，${permissionLabel(activeMode())}`}
              focusVisibleStyle={{ borderColor: c.accent, borderWidth: 1 }}
              hoverStyle={{ backgroundColor: selectedTint() }}
              style={{ ...row, gap: 5, height: 32, paddingHorizontal: 9, borderRadius: 16, backgroundColor: open() ? selectedTint() : c.bubble }}>
              <PermissionShield mode={activeMode()} color={open() ? c.accent : c.text} />
              <Text style={{ fontSize: 13, color: c.text }}>{permissionLabel(activeMode())}</Text>
              <Text style={{ fontSize: 10, color: c.muted }}>▾</Text>
            </Button>}>
            <View style={{ width: 248, gap: 3, padding: 8, borderRadius: 14, borderWidth: 1, borderColor: c.line, backgroundColor: c.card }}>
              <Text style={{ padding: 5, color: c.muted, fontSize: 12 }}>当前对话权限</Text>
              <Each of={permissionChoices.slice()}>{choice => {
                const selected = () => state()?.permissionMode === choice().mode;
                return <Button testID={`${toggleId}-${choice().mode}`} accessibilityLabel={choice().label}
                  selected={selected()} disabled={savingPermission()} onPress={() => { void selectPermission(choice().mode); }}
                  hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
                  style={{ ...row, padding: 8, borderRadius: 8, backgroundColor: selected() ? selectedTint() : "transparent" }}>
                  <PermissionShield mode={choice().mode} color={selected() ? c.accent : c.muted} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ color: c.text, fontSize: 14 }}>{choice().label}</Text>
                    <Text style={{ color: c.muted, fontSize: 11 }}>{choice().detail}</Text>
                  </View>
                  <If when={selected()}><Text style={{ color: c.accent }}>✓</Text></If>
                </Button>;
              }}</Each>
              <View style={{ borderTopWidth: 1, borderColor: c.line, padding: 5, gap: 4 }}>
                <Text style={{ color: c.muted, fontSize: 12 }}>更改从下一轮对话生效</Text>
                <If when={activeMode() !== state()?.permissionMode}>
                  <Text style={{ color: c.text, fontSize: 12 }}>已选{permissionLabel(state()?.permissionMode)}，实际使用{permissionLabel(activeMode())}</Text>
                </If>
                <If when={state()?.permissionDetail}><Text style={{ color: c.muted, fontSize: 12 }}>{state()?.permissionDetail}</Text></If>
              </View>
            </View>
          </Popover>
        </If>
        <If when={!busy() || hasDraft()}>
          <Action id={p.inReply ? "reply-send" : "send"} label="发送消息" icon="↑" primary disabled={savingPermission() || sending() || !hasDraft()} onPress={() => { void send(p.inReply); }} />
        </If>
        <If when={busy()}>
          <Action id={p.inReply ? "reply-stop" : "stop"} label={stopping() ? "正在停止回复" : "停止回复"} icon="■" disabled={stopping()} onPress={() => { void act(() => Personal.stop(agentId())); }} />
        </If>
      </View>
    </View>;
  }
  function TaskDetail(p: { task: () => Task | undefined }) {
    const trace = signal(false), submitting = signal(false);
    const currentStatus = () => p.task()?.status ?? "";
    const takingInput = () => canStopTask(currentStatus());
    const canContinue = () => takingInput() || ["completed", "review", "failed", "cancelled"].includes(currentStatus());
    async function submitFollowup() {
      const t = p.task(), owner = agentId(), text = followup();
      if (!t || !text.trim() || submitting() || !canContinue()) return;
      submitting.set(true);
      try {
        await act(async () => {
          await Personal.continueTask(owner, t.id, text);
          const key = `task-${t.id}`;
          if (Personal.draft(key) === text) {
            Personal.saveDraft(key, "");
            if (selected() === t.id && followup() === text) followup.set("");
          }
        });
      } finally { submitting.set(false); }
    }
    return <View style={{ gap: 14 }}>
      <Action label="‹ 最近活动" onPress={() => selected.set("")} />
      <Text style={{ fontSize: 18, fontWeight: "600", color: c.text }}>{p.task()?.title}</Text>
      <Text style={{ fontSize: 12, color: c.muted }}>{status(p.task()?.status ?? "")} · 第 {p.task()?.revision} 轮</Text>
      <View style={row}><Each of={[p.task()?.requesterId, p.task()?.assigneeId].filter((id): id is string => Boolean(id))}>{id => <Action label={agentName(id()) ?? id()} onPress={() => openAgent(id())} />}</Each></View>
      <TextView markdown={p.task()?.goal ?? ""} selectable styles={{ root: { fontSize: 14, color: c.text } }} />
      <If when={p.task()?.error}><Text style={{ fontSize: 13, color: "#b45147" }}>{p.task()?.error}</Text></If>
      <If when={p.task()?.result}><Text style={{ fontSize: 12, color: c.muted }}>执行结果</Text><TextView markdown={p.task()?.result ?? ""} selectable styles={{ root: { fontSize: 14, color: c.text } }} /></If>
      <If when={p.task()?.review}><Text style={{ fontSize: 12, color: c.muted }}>助手检查</Text><TextView markdown={p.task()?.review ?? ""} selectable styles={{ root: { fontSize: 14, color: c.text } }} /></If>
      <If when={canContinue()}><View style={{ gap: 8 }}>
        <Field id="task-followup-input" focus={takingInput()} label={takingInput() ? "补充要求" : "继续这件事"} value={followup()} onChange={v => { followup.set(v); const t = p.task(); if (t) Personal.saveDraft(`task-${t.id}`, v); }} placeholder="补充要求…" />
        <Action label={takingInput() ? "发送补充" : "继续执行"} disabled={!followup().trim() || submitting()} onPress={() => { void submitFollowup(); }} />
      </View></If>
      <If when={canStopTask(currentStatus())}><Action label="停止这个事项" disabled={submitting()} onPress={() => { const t = p.task(); if (t) void act(() => Personal.stopTask(agentId(), t.id)); }} /></If>
      <Action label={trace() ? "收起执行记录" : "查看执行记录 ›"} onPress={() => trace.set(!trace())} />
      <If when={trace()}><Text style={{ fontSize: 11, color: c.muted }}>{p.task()?.cwd}</Text><Text style={{ fontSize: 11, lineHeight: 17, color: c.muted, fontFamily: "Menlo" }}>{p.task()?.trace || "尚无记录"}</Text></If>
    </View>;
  }
  function ProfileTab(p: { tab: "activity" | "library"; label: string }) {
    return <Button testID={`profile-tab-${p.tab}`} accessibilityLabel={p.label} onPress={() => { selected.set(""); profileTab.set(p.tab); }}
      focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
      style={{ flex: 1, height: 32, alignItems: "center", justifyContent: "center", borderRadius: 8,
        borderWidth: 1, borderColor: profileTab() === p.tab ? c.line : "transparent", backgroundColor: profileTab() === p.tab ? c.card : "transparent" }}>
      <Text style={{ fontSize: 14, fontWeight: profileTab() === p.tab ? "600" : "400", color: profileTab() === p.tab ? c.text : c.muted }}>{p.label}</Text>
    </Button>;
  }
  return <View onLayout={e => viewport.set(e.bounds.size)} style={{ flex: 1, backgroundColor: c.paper }}>
    <If when={state()} else={<View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}><Text style={{ color: c.muted }}>{startupError() || connectionError() || "正在打开 Tidepool…"}</Text><If when={startupError()}><Action label="重试启动" primary onPress={() => { void start(); }} /></If></View>}>
    <If when={state()?.setup === "new" || (state()?.setup === "migration" && migrating())} else={<>
    <View style={{ flex: 1, flexDirection: "row" }}>
    <If when={viewport().width >= 640 || rosterOpen()}><View testID="agent-roster" style={{ width: compact() ? 80 : 248, paddingTop: 44, paddingHorizontal: 10, paddingBottom: 14, gap: 18, borderRightWidth: 1, borderColor: c.line, backgroundColor: c.sidebar }}>
      <If when={!compact()}><View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
        <SidebarIcon kind="collapse" label={compact() ? "展开侧栏" : "收起侧栏"} onPress={() => compact.set(!compact())} />
        <SidebarIcon kind="search" label="搜索 Agent" onPress={() => searchOpen.set(true)} />
      </View></If>
      <Each of={roster().filter(a => a.id === mainAgentId())}>{a => <AgentEntry agent={a} pinned />}</Each>
      <If when={state()?.attention.length}><View testID="attention" style={{ gap: 3, maxHeight: viewport().height * 0.24 }}>
        <Text style={{ fontSize: 12, fontWeight: "600", paddingHorizontal: 6, color: c.muted }}>等我处理</Text>
        <Scroll style={{ flexShrink: 1 }}><Each of={state()?.attention ?? []} key={a => a.agentId + "/" + a.id}>{item => <Button
          testID={`attention-${item().id}`} accessibilityLabel={`${agentName(item().agentId)} · ${item().kind === "approval" ? "待批准" : "需要核查"} · ${attentionTitle(item())}`}
          onPress={() => { void locateAttention(item()); }} hoverStyle={{ backgroundColor: c.bubble }}
          style={{ gap: 3, padding: 6, borderRadius: 8 }}>
          <Text style={{ fontSize: 13, color: c.text, numberOfLines: 1 }}>{compact() ? (item().kind === "approval" ? "待批准" : "核查") : attentionTitle(item())}</Text>
          <Text style={{ fontSize: 11, color: c.muted, numberOfLines: 1 }}>{agentName(item().agentId)}{compact() ? "" : item().kind === "approval" ? " · 待批准" : " · 需要核查"}</Text>
        </Button>}</Each></Scroll>
      </View></If>
      <View style={{ height: 1, marginHorizontal: compact() ? 10 : 12, backgroundColor: c.line }} />
      <Scroll style={{ flex: 1 }} contentStyle={{ gap: 5 }}>
        <If when={!compact()}><Text style={{ fontSize: 12, paddingHorizontal: 10, paddingBottom: 6, color: c.muted }}>我的 Agent</Text></If>
        <Each of={roster().filter(a => a.id !== mainAgentId())}>{a => <AgentEntry agent={a} />}</Each>
      </Scroll>
      <If when={compact()}><View style={{ alignItems: "center", gap: 12 }}>
        <SidebarIcon kind="collapse" label="展开侧栏" onPress={() => compact.set(false)} />
        <SidebarIcon kind="search" label="搜索 Agent" onPress={() => searchOpen.set(true)} />
      </View></If>
      <View style={{ flexDirection: compact() ? "column" : "row", alignItems: "center", justifyContent: "space-between", gap: 4, borderTopWidth: 1, borderColor: c.line, paddingTop: 10 }}>
        <SidebarIcon kind="settings" label="设置" onPress={() => appSettings.open()} />
        <SidebarIcon kind="github" label="打开 GitHub 仓库" onPress={() => { void openUrl("https://github.com/Rosemary1812/Tidepool").then(result => { if (!result.opened) { appSettings.error.set("无法打开 GitHub，请检查默认浏览器"); appSettings.open(); } }).catch(() => { appSettings.error.set("无法打开 GitHub，请检查默认浏览器"); appSettings.open(); }); }} />
      </View>
    </View></If>
    <View onLayout={e => chatColumn.set({ x: e.bounds.origin.x, width: e.bounds.size.width })} style={{ flex: 1 }}>
    <View style={{ height: 116, paddingTop: 28, alignItems: "center", justifyContent: "center" }}>
      <If when={panel() !== "profile"}><View style={{ alignItems: "center", gap: 3 }}>
        <View onFocusIn={() => avatarFocused.set(true)} onFocusOut={() => avatarFocused.set(false)}><Button testID="avatar" accessibilityLabel="打开事项面板" onPress={() => { openActivity(); }}><Avatar name={state()?.settings.name} mascot={agentMascot(agentId())} id="header-avatar" size={56} state={avatarActivity()} engaged={avatarFocused()} /></Button></View>
        <Button disabled={state()?.setup !== "ready"} accessibilityLabel="编辑助手" hoverStyle={{ backgroundColor: c.bubble }} onPress={() => panel.set("identity")} style={{ paddingHorizontal: 10, paddingVertical: 2, borderRadius: 12, backgroundColor: c.card }}><Text style={{ fontSize: 12, color: c.text }}>{state()?.settings.name ?? ""}</Text></Button>
      </View></If>
      <If when={viewport().width < 640}><View style={{ position: "absolute", left: 8, top: 46 }}>
        <Action label="切换 Agent" onPress={() => rosterOpen.set(!rosterOpen())} />
      </View></If>
    </View>
    <If when={state()?.setup === "migration"}><View style={{ ...row, flexWrap: "wrap", paddingHorizontal: 20, paddingVertical: 12, backgroundColor: c.card }}>
      <Text style={{ flex: 1, fontSize: 14, color: c.text }}>这位助手需要更换本地 Agent 才能继续工作。</Text>
      <Action id="migrate-agent" label="选择新连接" primary onPress={() => { panel.set("closed"); reply.set(null); migrating.set(true); }} />
    </View></If>
    <If when={state()?.setup === "ready" && (notice() || connectionError() || state()?.error || ["connecting", "stopping"].includes(state()?.mainStatus ?? ""))}><View style={{ ...row, paddingHorizontal: 20, paddingVertical: 8, backgroundColor: dark() ? "#392a28" : "#fbefec" }}><Text style={{ flex: 1, fontSize: 12, color: "#b45147", numberOfLines: 3 }}>{notice() || connectionError() || state()?.error || (state()?.mainStatus === "stopping" ? "正在等待停止确认。无响应时可强制重连，未确认的输入不会重发。" : "正在连接…")}</Text><Action id="reconnect" label={state()?.mainStatus === "stopping" ? "强制重连" : "重连"} onPress={() => { void act(() => connectionError() ? Personal.start() : Personal.reconnect(agentId())); }} /><Action label="设置" onPress={() => { openActivity(); }} /></View></If>
    <View onLayout={e => transcriptTop.set(e.bounds.origin.y)} style={{ flex: 1, opacity: reply() ? 0.30 : 1,
      transitionProperty: "opacity", transitionDuration: reduceMotion() ? 0 : 280 }}>
    <If when={messages().length > 0} else={<View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 28, paddingBottom: 72 }}><Text style={{ fontSize: 20, color: c.text }}>{state()?.setup === "ready" ? "今天，想一起处理什么？" : "这里还没有聊天记录"}</Text><If when={state()?.setup === "ready"}><Text style={{ fontSize: 14, color: c.muted }}>给助手发一条消息，或从这个问题开始。</Text><Action id="conversation-starter" label="你能帮我做什么？" onPress={() => { if (!draft().trim()) edit("你能帮我做什么？"); mainInput?.focus(); }} /></If></View>}>
      <List testID="messages" ref={list} each={messages()} keyExtractor={m => m.id} estimatedItemSize={100} initialScrollAtEnd maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 60 }} style={{ flex: 1 }} contentStyle={{ paddingTop: 10, paddingBottom: 12 }}>{item => <MessageRow message={item} />}</List>
    </If>
    <If when={state()?.approvals.some(a => a.status === "pending")}><Scroll style={{ maxHeight: viewport().height * 0.32, flexShrink: 1 }} contentStyle={{ gap: 6 }}>
      <Each of={state()?.approvals.filter(a => a.status === "pending") ?? []} key={a => a.id}>{a => <View
        ref={ref => { approvalRefs.set(a().id, ref); cleanup(() => approvalRefs.delete(a().id)); }}
        focusable testID={`approval-card-${a().id}`} accessibilityLabel={`审批请求 · ${a().method}`}
        style={{ width: "92%", maxWidth: width(), alignSelf: "center", padding: 15, gap: 8, borderRadius: 16, borderWidth: focusedApproval() === a().id ? 2 : 1, borderColor: focusedApproval() === a().id ? c.accent : "#bda580", backgroundColor: c.card }}>
        <Text style={{ fontSize: 14, color: c.text }}>需要你确认</Text>
        <If when={state()?.attention.find(item => item.kind === "approval" && item.id === a().id)}>{item =>
          <Text style={{ fontSize: 12, color: c.muted, numberOfLines: 1 }}>{attentionTitle(item())}</Text>
        }</If>
        <Scroll style={{ maxHeight: 120 }}><Text style={{ fontSize: 11, color: c.muted }}>{a().detail}</Text></Scroll>
        <View style={row}><Action label="拒绝" disabled={Boolean(connectionError()) || deciding().includes(a().id)} onPress={() => { void decide(a().id, false); }} />
          <Action label="仅批准本次" primary disabled={Boolean(connectionError()) || deciding().includes(a().id)} onPress={() => { void decide(a().id, true); }} /></View>
      </View>}</Each>
    </Scroll></If>
    <If when={state()?.setup === "ready"}><Composer /></If>
    </View>
    <If when={reply()}><View style={{ position: "absolute", top: transcriptTop(), bottom: 0, right: 0, left: 0, pointerEvents: "none",
      backdropFilter: "blur(14px)", maskImage: "linear-gradient(white, white)" }} /></If>
    </View>
    <If when={panel() === "profile" ? state() : null}>{current =>
      <View testID="task-panel" style={{ ...(viewport().width < 760 ? { position: "absolute", top: 0, right: 0, bottom: 0, width: Math.min(372, viewport().width) } : { width: 372 }),
        borderLeftWidth: 1, borderColor: c.line, backgroundColor: dark() ? c.sidebar : "#fffefa" }}>
        <View style={{ alignItems: "center", paddingTop: 24, paddingHorizontal: 24, paddingBottom: 16, borderBottomWidth: 1, borderColor: c.line }}>
          <View style={{ position: "absolute", top: 44, right: 14 }}><Action label="关闭事项面板" icon="×" onPress={closePanel} /></View>
          <Avatar mascot={agentMascot(agentId())} size={60} state={avatarActivity()} />
          <Text style={{ fontSize: 21, fontWeight: "600", color: c.text, numberOfLines: 1, maxWidth: "100%", marginTop: 4 }}>{current().settings.name}</Text>
          <If when={current().setup === "ready"} else={<Action label="选择新连接" onPress={() => { closePanel(); migrating.set(true); }} />}>
            <EngineSummary value={current().settings} open={() => engineOpen.set(true)} />
          </If>
          <View style={{ flexDirection: "row", alignSelf: "stretch", padding: 2, marginTop: 12, borderRadius: 10, backgroundColor: c.bubble }}>
            <ProfileTab tab="activity" label="活动" /><ProfileTab tab="library" label="资料库" />
          </View>
        </View>
        <If when={profileTab() === "activity"} else={<View style={{ flex: 1, paddingHorizontal: 24, paddingVertical: 18 }}><AgentLibrary state={current()} /></View>}>
          <If when={selected()} else={<AgentActivity state={state} colors={c} statusLabel={status} onTask={openActivity} onApproval={closePanel} routines={<RoutinesSection snapshot={state} refresh={refresh} />} />}>
            <Scroll style={{ flex: 1 }} contentStyle={{ padding: 22 }}><TaskDetail task={task} /></Scroll>
          </If>
        </If>
        <If when={profileTab() === "activity" && runningCount() > 0}><View style={{ paddingHorizontal: 18, paddingBottom: 14 }}><RunningSessionCount count={runningCount()} placement="activity" /></View></If>
      </View>
    }</If>
    </View>
    <If when={appSettings.section()}><GlobalSettings settings={appSettings} viewport={viewport()} /></If>
    <If when={reply()}><Dialog animation={reduceMotion() ? "none" : "fade"} testID="reply-panel" accessibilityLabel="引用回复" closeOnEscape={!searchOpen() && !composing()} onOpen={() => replyInput?.focus()} onClose={() => mainInput?.focus()} onOpenChange={e => { if (!e.open) closeReply(); }}
      backdropStyle={{ backgroundColor: "transparent" }} style={{ position: "absolute", top: transcriptTop(), bottom: 0, left: chatColumn().x, width: chatColumn().width, backgroundColor: "transparent" }}>
      <View style={{ flex: 1, justifyContent: "center" }}>
        <Button accessibilityLabel="关闭引用回复" onPress={closeReply} style={{ flex: 1, minHeight: 20 }} />
        <Scroll ref={replyList} testID="reply-messages" onScroll={e => {
          followThreadEnd = e.contentSize.height - e.size.height - e.offset.y <= 60;
        }} onLayout={e => {
          if (sourceTop === undefined) return;
          const distance = sourceTop - transcriptTop() - e.bounds.origin.y - 7;
          sourceTop = undefined;
          if (!reduceMotion()) {
            threadOffset.set(distance);
            threadOffset.timing(0, { duration: 280, easing: Easing.out(Easing.cubic) });
          }
        }} style={{ flexShrink: 1, transform: [{ translateY: threadOffset }] }}>
          <View onLayout={() => { if (followThreadEnd) replyList?.scrollToEnd({ animated: false }); }}>
          <If when={reply()}>{root => <MessageRow message={root} thread />}</If>
          <Each of={replies()} key={m => m.id}>{m => <MessageRow message={m} thread />}</Each>
          </View>
        </Scroll>
        <Button accessibilityLabel="返回主对话" onPress={closeReply} style={{ flex: 1, minHeight: 20 }} />
      </View>
      <If when={state()?.setup === "ready"}><Composer inReply /></If>
    </Dialog></If>
    <If when={engineOpen() && state()}><AgentEngineEditor manage={resume => appSettings.open("engines", resume)} agentId={agentId()} viewport={viewport()} mascot={agentMascot(agentId())} value={state()?.settings ?? defaultSettings} close={() => engineOpen.set(false)} /></If>
    <If when={panel() === "identity" && state()}><IdentityEditor viewport={viewport()} mascot={agentMascot(agentId())} value={state()?.settings ?? defaultSettings} save={name => Personal.renameAgent(agentId(), name)} close={closePanel} /></If>
    <If when={searchOpen()}><Dialog testID="agent-search" accessibilityLabel="搜索工作区" closeOnEscape={!composing()} onOpenChange={e => { if (!e.open) closeSearch(); }} backdropStyle={{ backgroundColor: "#00000030" }} style={{ position: "absolute", top: Math.max(48, viewport().height * 0.12), left: Math.max(16, (viewport().width - 480) / 2), width: Math.min(480, viewport().width - 32), maxHeight: viewport().height * 0.75, padding: 16, gap: 12, borderRadius: 22, backgroundColor: c.card }}>
      <View style={row}><Input testID="agent-search-input" accessibilityLabel="搜索工作区" autoFocus value={searchQuery()}
        onChange={e => searchQuery.set(e.value)} onCompositionChange={e => composing.set(e.composing)}
        placeholder="搜索 Agent、消息、事项或文件…" onSubmit={() => { void openHit(results()[hitIndex()]); }}
        style={{ flex: 1, height: 40, paddingHorizontal: 10, fontSize: 15, color: c.text, backgroundColor: c.bubble, borderRadius: 12 }} />
        <Action label="关闭搜索" icon="×" onPress={closeSearch} /></View>
      <If when={results().length}><List ref={restoreSearchList} each={results()} keyExtractor={hitKey} estimatedItemSize={58}
        style={{ height: Math.min(viewport().height * 0.50, results().length * 68) }}>{(item, index) => <View>
        <If when={!index() || results()[index() - 1]?.kind !== item().kind}><Text style={{ color: c.muted, fontSize: 12, padding: 5 }}>{searchGroups.find(([kind]) => kind === item().kind)?.[1]}</Text></If>
        <Button testID={`search-${item().kind}-${item().kind === "agent" ? item().title : item().id}`} accessibilityLabel={`${agentName(item().agentId)} · ${item().title}`}
          onPress={() => { void openHit(item()); }} style={{ paddingHorizontal: 10, paddingVertical: 6, gap: 3, borderRadius: 8, backgroundColor: hitIndex() === index() ? c.bubble : "transparent" }}>
          <Text style={{ fontSize: 14, color: c.text, numberOfLines: 2 }}>{item().title}</Text>
          <Text style={{ fontSize: 12, color: c.muted, numberOfLines: 1 }}>{[agentName(item().agentId), hitContext(item())].filter(Boolean).join(" · ")}</Text>
        </Button></View>}</List></If>
      <If when={searchError() || (!loadingSearch() && !results().length)}><Text style={{ padding: 10, fontSize: 14, color: c.muted }}>{searchError() || "没有找到匹配的结果"}</Text></If>
      <Text style={{ fontSize: 11, color: c.muted }}>↑ ↓ 选择 · Enter 打开 · Esc 关闭</Text>
    </Dialog></If>
    </>}>
      <AgentSetup agentId={agentId()} initial={state()?.settings ?? defaultSettings} migration={state()?.setup === "migration"} mascot={agentMascot(agentId())} refresh={refresh} history={() => migrating.set(false)} />
    </If></If>
  </View>;
}
mount(App);
