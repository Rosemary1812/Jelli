import { createWelcome } from "./welcome";
import { WelcomeHint, welcomeHintWidth } from "./WelcomeHint";
import { createInteraction, type InteractionTarget } from "./interaction";
import { ActionTip, bindings, Keycaps, keys } from "./Shortcuts";
import { editEnd, matchingSkills, skillQuery, type AgentSkill } from "./slash-commands";
import { createSidePanels } from "./SidePanels";
import { AgentConfirmation, AgentMenu, AgentActions, type AgentChange } from "./AgentMenu";
import { manualUnread, sidebarAgents, restorePins, restoreReadState, rosterMarker, createReadTracker, type ReadState } from "./roster-read";
import { createApprovalQueue } from "./approval";
import { ApprovalQueue, type Decision } from "./ApprovalCard";
import { permissionChoices } from "./permissions";
import { t, localizeError } from "./i18n";
import { Channel } from "./Channel";
import { fileStillMatches, scheduleSearch, searchLimit, searchPage } from "./search-refresh";
import { createNavigation } from "./navigation";
import { createWindowRefresh, waitForRevision } from "./window-refresh";
import { createThreadHistory, useThreadList } from "./thread-history";
import { createDraftWriter } from "./draft-writer";
import { createChannel } from "./channel-state";
import { exchangeTimeline, groupExchanges, peerOf } from "./exchange-groups";
import { Exchange, ExchangeLink, type ExchangeTarget } from "./Exchange";
import { writerWait } from "./writer-wait";
import { sessionProblem } from "./session-problem";
import { reconnectId, sameNotice, sessionRecoveryKey } from "./notice-identity";
import { appendedTail, createMessageArrivals } from "./message-arrivals";
import { createMessageMotion } from "./MessageMotion";
import { AgentMarkdown, BubbleBody, bubbleStyle } from "./ChatBubble";
import { createDeveloperTools } from "./DeveloperTools";
import { Storage, platform, Canvas, Path2D, batch, cleanup, openUrl, createAnimatedValue, Easing, lifecycle, reduceMotion, signal, effect, keymap, computed, List, Scroll, Text, View, type InputRef, type ListRef, type ScrollRef, type ViewRef, type ViewStyle, type JSX } from "nsh";
import { skillCube, pickSkill, restoredDoc, skillDraft, skillEditor, textOffset, type Picked } from "./skill-editor";
import { Button, Dialog, Input, Popover, RichEditor, RichEditorPlugin, type RichEditorSession, Scrollbar, Tooltip } from "nsh/base";
import { Application, currentWindow, Tray } from "nsh/desktop";
import type { JelliModule } from "jelli/native";
import { parseFiles } from "./media-data";
import { ResendButton } from "./MessageRetry";
import { AttachmentPreview, Files, Media } from "./Media";
import { gear16, markGithub16 } from "./vendor/octicons/paths";
import avatar from "./assets/avatar.svg";
import { IdentityEditor } from "./IdentityEditor";
import { mascots, mascotForAgent, mascotTint, type Mascot } from "./sea-mascots";
import { GenUI } from "./GenUI";
import { RoutinesSection } from "./RoutinesSection";
import { GlobalSettings, createGlobalSettings } from "./GlobalSettings";
import { AgentSetup } from "./AgentSetup";
import { c, dark, profile, row } from "./palette";
import { WaitingAvatar } from "./WaitingAvatar";
import { firstReply, sharesWaitRow, waitingInput, type PendingSend } from "./reply-wait";
import { Avatar } from "./Avatar";
import { AgentEngineEditor, engineSummary } from "./AgentEngineEditor";
import { taskCards, taskDeliveryIds, taskExcerpt, taskRecordSummary } from "./task-cards";
import { timestamp } from "./sidebar-dates";
import { AgentLibrary } from "./AgentLibrary";
import { avatarState, type AvatarState } from "./avatar-state";

import { mergePage, recoverRemovedAgent, withContext, type DesktopState as State } from "./desktop-state";
type Agent = State["agents"][number];
type Message = State["messages"][number];
type Settings = State["settings"];
function creationLink(message: Message, agents: Agent[]) {
  if (!message.agentCreated || message.role !== "agent" || message.text || message.relatedTaskId || message.status !== "sent") return undefined;
  return agents.find(agent => agent.id === message.relatedAgentId);
}
type Panel = "closed" | "profile";
const defaultSettings: Settings = { thinkingEffort: "", codexModel: "", acpName: "", acpCommand: "", acpArgs: [], acpModel: "", name: "", duty: "", kernel: "", workspace: "", piPath: "pi", codexPath: "codex", provider: "", model: "" };
const permissionLabel = (mode: string | undefined) => permissionChoices().find(choice => choice.mode === mode)?.label ?? t("待确认", "Pending");
function PermissionShield(p: { mode?: string; color: string; size?: number }) {
  const size = p.size ?? 16;
  const outline = new Path2D("M8 1.5 L14 3.6 V8 Q14 12 8 15 Q2 12 2 8 V3.6 Z");
  const marks = {
    ask: new Path2D("M5 8 L7 10 L11 6"),
    auto: new Path2D("M9 4.5 L6 8.5 H9.5 L7.5 12"),
    full: new Path2D("M8 5 V8.5 M8 11 V11.2"),
  };
  return <Canvas style={{ width: size, height: size }} draw={ctx => {
    ctx.scale(size / 16, size / 16);
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 1.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(outline);
    if (p.mode === "ask" || p.mode === "auto" || p.mode === "full") ctx.stroke(marks[p.mode]);
  }} />;
}
const statuses: Record<string, () => string> = {
  not_sent: () => t("未发出", "Not sent"),
  unconfirmed: () => t("接收未确认，请核查后再发送", "Delivery unconfirmed. Check before resending."),
  waiting: () => t("等待协作结果", "Waiting for collaborators"),
  idle: () => t("随时在这里", "Ready"),
  connecting: () => t("正在连接", "Connecting"),
  running: () => t("正在处理", "Working"),
  starting: () => t("准备执行", "Starting"),
  approval: () => t("需要你确认", "Approval required"),
  stopping: () => t("正在停止", "Stopping"),
  review: () => t("等待检查", "Awaiting review"),
  completed: () => t("已完成", "Completed"),
  failed: () => t("执行失败", "Failed"),
  error: () => t("执行失败", "Execution failed"),
  cancelled: () => t("已停止", "Stopped"),
  unknown: () => t("需要核查", "Needs review"),
  queued: () => t("等待发送", "Queued"),
  sent: () => t("已发送", "Sent"),
  sending: () => t("正在发送", "Sending"),
  interrupted: () => t("已中断", "Interrupted"),
};
const status = (value: string) => statuses[value]?.() ?? value;
const taskStatus = (value: string) => value === "queued" ? t("排队中", "Queued") : status(value);
function MessageStatus(p: { message: () => Message }) {
  const code = () => p.message().status;
  const label = () => {
    const detail = p.message().statusDetail?.trim();
    return detail ? localizeError(detail) : status(code());
  };
  return <View testID={`status-${p.message().id}`} accessibilityLabel={label()}
    style={{ width: 22, height: 26, alignItems: "center", justifyContent: "center" }}
    tooltip={<Tooltip placement={p.message().role === "user" ? "left" : "top"} style={{ maxWidth: 300, padding: 8, borderRadius: 8, backgroundColor: c.text }}>
      <Text style={{ color: c.paper, fontSize: 12, lineHeight: 17 }}>{label()}</Text>
    </Tooltip>}>
    <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
      const value = code();
      const stopped = value === "cancelled";
      const uncertain = value === "unknown" || value === "unconfirmed";
      ctx.strokeStyle = stopped ? c.muted : uncertain ? (dark() ? "#efb766" : "#a26a19") : (dark() ? "#ff958a" : "#bd5147");
      ctx.lineWidth = 1.45;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(8, 8, 6.35, 0, Math.PI * 2);
      ctx.stroke();
      if (stopped) ctx.stroke(new Path2D("M6 6 H10 V10 H6 Z"));
      else if (uncertain) ctx.stroke(new Path2D("M6.2 6 Q6.4 4.5 8 4.5 C10.2 4.5 10.5 6.8 9 7.6 Q8 8.2 8 9 M8 11.3 V11.4"));
      else ctx.stroke(new Path2D("M8 4.7 V8.8 M8 11.2 V11.3"));
    }} />
  </View>;
}
const canContinueStopped = (m: Message) => m.role === "user" && m.status === "cancelled"
  && m.statusDetail === "执行已停止" && !m.relatedTaskId && !m.id.startsWith("ui-event-");
function StoppedResume(p: { message: () => Message; disabled: boolean; resume: () => void }) {
  const hovered = signal(false);
  const label = () => t("继续执行", "Continue execution");
  return <Button testID={`status-${p.message().id}`} accessibilityLabel={label()}
    disabled={p.disabled} onPress={p.resume}
    onMouseEnter={() => hovered.set(true)} onMouseLeave={() => hovered.set(false)}
    style={{ width: 22, height: 26, borderRadius: 6, alignItems: "center", justifyContent: "center" }}
    hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
    tooltip={<ActionTip label={p.disabled ? t("执行已停止", "Execution stopped") : label()} placement="left" />}>
    <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
      const ready = hovered() && !p.disabled;
      ctx.strokeStyle = ready ? c.text : c.muted;
      ctx.lineWidth = 1.45;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.arc(8, 8, 6.35, 0, Math.PI * 2);
      ctx.stroke();
      ctx.stroke(new Path2D(ready ? "M6.5 5 L11 8 L6.5 11 Z" : "M6 6 H10 V10 H6 Z"));
    }} />
  </Button>;
}
const canStopTask = (status: string) => ["queued", "starting", "running", "approval", "waiting"].includes(status);

// Keep existing plain-text drafts readable. Imported files stay out of the
// editable input, even when a caption is typed after pasting an image.
const draftPrefix = "\u0000attachments:";
function unpackDraft(raw: string): { text: string; files: string; picks?: Picked[] } {
  if (raw.startsWith(draftPrefix)) {
    try {
      const { text, files, picks } = JSON.parse(raw.slice(draftPrefix.length));
      if (typeof text === "string" && typeof files === "string") return { text, files, picks: Array.isArray(picks) ? picks : undefined };
    } catch {}
  }
  return { text: raw, files: "" };
}
function packDraft(text: string, files: string, picks?: Picked[]) {
  return files || picks?.length ? draftPrefix + JSON.stringify({ text, files, picks: picks?.length ? picks : undefined }) : text;
}

function EngineSummary(p: { value: Settings; open: () => void }) {
  return <View testID="settings-panel" style={{ alignItems: "center", maxWidth: "100%" }}>
    <Button testID="engine-settings" accessibilityLabel={t(`运行引擎 · ${engineSummary(p.value)}`, `Engine · ${engineSummary(p.value)}`)} onPress={p.open}
      hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
      style={{ ...row, maxWidth: "100%", minHeight: 28, paddingHorizontal: 10, borderRadius: 8 }}>
      <Text style={{ flexShrink: 1, fontSize: 13, color: profile.muted, numberOfLines: 1 }}>{engineSummary(p.value)}</Text>
      <Text style={{ fontSize: 16, color: profile.muted }}>›</Text>
    </Button>
  </View>;
}
function scrollbarTheme(backgroundColor: string) {
  const thumb = { borderRadius: 3, backgroundColor };
  return {
    motion: { idle: 700, exit: 300 }, minThumbLength: 32,
    vertical: {
      style: { position: "absolute", top: 0, bottom: 0, right: 0, width: 12, padding: 1, alignItems: "flex-end" },
      thumbStyle: { ...thumb, width: 5 },
    },
    horizontal: {
      style: { position: "absolute", left: 0, right: 0, bottom: 0, height: 12, padding: 1, flexDirection: "row", alignItems: "flex-end" },
      thumbStyle: { ...thumb, height: 5 },
    },
  } as const;
}

export function App({ client: Jelli, simulated = false }: { client: JelliModule; simulated?: boolean }) {
  const ui = createInteraction(!simulated && typeof Jelli.traceInteraction === "function"
    ? (stage, detail, ms) => Jelli.traceInteraction(stage, detail, ms) : undefined);
  const sendArrow = new Path2D("M10 17V3M4.5 8.5 10 3l5.5 5.5");
  const attachPlus = new Path2D("M3 10H17M10 3V17");
  function Action(p: { target?: InteractionTarget; label: string; onPress: () => void; primary?: boolean; outlined?: boolean; disabled?: boolean; id?: string; icon?: string; shortcut?: "send" | "close" }) {
    return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={() => ui.press(p.target ?? "action", p.onPress)}
      tooltip={p.icon ? <ActionTip label={p.label} shortcut={p.shortcut && keys[p.shortcut]} showNewline={p.shortcut === "send"}
        onEscape={p.shortcut === "close" ? p.onPress : undefined} /> : undefined}
      hoverStyle={{ backgroundColor: p.primary ? c.accentHover : c.bubble }} focusVisibleStyle={{ borderColor: c.accent, borderWidth: 2 }}
      style={{ borderWidth: p.outlined ? 1 : 0, borderColor: c.line, paddingHorizontal: p.icon ? 0 : 12, paddingVertical: p.icon ? 0 : 7, width: p.icon ? 32 : undefined, height: p.icon ? 32 : undefined, justifyContent: "center", alignItems: "center", borderRadius: 16, backgroundColor: p.primary ? c.accent : "transparent", opacity: p.disabled ? 0.35 : 1 }}>
      <If when={p.icon === "↑" || p.icon === "＋"} else={
        <Text style={{ fontSize: p.icon ? 20 : 13, color: p.primary ? c.onAccent : p.outlined ? c.text : c.muted }}>{p.icon ?? p.label}</Text>
      }>
        <Canvas style={{ width: 20, height: 20 }} draw={ctx => {
          ctx.strokeStyle = p.primary ? c.onAccent : c.muted;
          ctx.lineWidth = p.icon === "↑" ? 2 : 1.5;
          ctx.lineCap = "round"; ctx.lineJoin = "round";
          ctx.stroke(p.icon === "↑" ? sendArrow : attachPlus);
        }} />
      </If>
    </Button>;
  }
  const mainAgentId = signal("");
  const appSettings = createGlobalSettings(simulated);
  effect(() => Scrollbar.setTheme(scrollbarTheme(dark() ? "#69696e" : "#e0e0e0")));
  const engineOpen = signal(false);
  const searchOpen = signal(false), searchQuery = signal("");
  const taskRecord = signal<{ owner: string; id: string } | null>(null);
  const migrating = signal(false);
  const creating = signal<Mascot | null>(null);
  const exchange = signal<ExchangeTarget | null>(null);
  const agentId = signal(""), rosterOpen = signal(false), roster = signal<State["agents"]>([]);
  const state = signal<State | null>(null), notice = signal(""), connectionError = signal(""), panel = signal<Panel>("closed");
  const drafts = createDraftWriter(Jelli, message => notice.set(message));
  const channel = createChannel(Jelli, drafts.save);
  const draft = signal(""), reply = signal<Message | null>(null), replyDraft = signal(""), sending = signal(false);
  const pendingSend = signal<PendingSend | null>(null);
  const waiting = computed(() => {
    const chat = state();
    if (!chat || connectionError() || chat.selectedAgentId !== agentId()) return;
    return waitingInput(chat, pendingSend());
  });
  const diveDuration = 150;
  const diving = signal<{ id: string; replyTo: string } | null>(null);
  effect(() => {
    if (!diving()) return;
    const timer = setTimeout(() => diving.set(null), diveDuration);
    return () => clearTimeout(timer);
  });
  const viewport = signal({ width: 1000, height: 780 }), composing = signal(false), avatarFocused = signal(false);
  const { layout, edges, compact, toggleRosterSize, Divider } =
    createSidePanels(() => viewport().width, () => panel() === "profile", rosterOpen, closePanel);

  // Only ambient motion rests when the user switches apps. A working
  // agent still shows its progress in a visible, inactive window.
  const pauseIdleAvatar = computed(() => lifecycle() !== "active");
  const avatarActivity = computed(() => avatarState(state(), sending(), Boolean(connectionError())));
  let list: ListRef | undefined, replyList: ScrollRef | ListRef | undefined, mainInput: Pick<InputRef, "focus" | "blur"> | undefined, replyInput: Pick<InputRef, "focus" | "blur"> | undefined;
  const arrivals = createMessageArrivals();
  const startupError = signal("");
  let mounted = true, started = false, starting = false;
  const developer = createDeveloperTools(Jelli, state, simulated ? undefined : client => App({ client, simulated: true }));
  const window = currentWindow();
  const titleBarHeight = 42;
  effect(() => { window.set({ title: simulated ? t("水母 · 模拟数据", "Jelli · Sample data") : "Jelli", titleBar: { style: "hidden", height: titleBarHeight } }); });
  if (!simulated) {
    window.on("closePress", () => { void drafts.flush(); window.hide(); });
    cleanup(Application.on("reopen", () => window.focus()));
    cleanup(Application.on("quit", drafts.finish));
    cleanup(drafts.finish);
  }
  window.focus();
  if (!simulated) effect(() => { Tray.set({ icon: avatar, tooltip: "Jelli", onClick: () => window.focus(), menu: [{ label: t("打开 Jelli", "Open Jelli"), onSelect: () => window.focus() }, { label: t("停止当前 Agent", "Stop current agent"), onSelect: () => { void act(() => Jelli.stop(agentId())); } }, { label: t("退出客户端（后台继续）", "Quit Jelli (keep service running)"), role: "quit" }] }); });
  cleanup(() => { mounted = false; if (!simulated) Tray.set(null); });
  const pins = signal<string[]>([]);
  const primary = computed(() => roster().find(a => a.id === mainAgentId()));
  const others = computed(() => sidebarAgents(roster(), mainAgentId(), pins()));
  const change = signal<AgentChange | null>(null);
  const editing = signal<Agent | null>(null);
  let owner = "";
  let saving = Promise.resolve();
  function persist(prefix: string, value: ReadState | string[]) {
    const key = prefix + owner;
    if (!simulated) saving = saving.then(() => Storage.setItem(key, JSON.stringify(value)))
      .catch(() => { notice.set(t("侧栏设置未能保存", "Could not save sidebar settings")); });
  }
  function setPins(next: string[]) {
    pins.set(next);
    persist("roster.pins.v1.", next);
  }
  function acknowledge(id: string) {
    const target = appearance(id);
    if (target && read()?.[id] === manualUnread) setRead({ ...read(), [id]: target.lastIncomingId || "" });
  }
  const { read, mark: setRead, restore: restoreRead } = createReadTracker(() => {
    const current = state();
    if (!current?.mainAgentId || current.setup !== "ready" || owner !== (current.rosterId || current.mainAgentId)) return;
    const win = window.state();
    const visible = (simulated || (win?.focused && win.visible && !win.minimized)) && !channel.active() && !exchange() && !reply() &&
      !appSettings.section() && !editing() && !change() && panel() === "closed" && !searchOpen() && !taskRecord() ? current.selectedAgentId : "";
    return { agents: current.agents, visible };
  }, value => persist("roster.read.v1.", value));
  // Only reuse snapshots at the current workspace revision (including permissions).
  const recent = new Map<string, State>();
  const appending = signal(false);
  const readingHistory = signal(false);
  let draggingMessages = false;
  const positions = new Map<string, { id: string; offset: number }>();
  function updateRoster(next: State) {
    const key = next.rosterId || next.mainAgentId;
    if (key && key !== owner) {
      owner = key;
      restoreRead(simulated ? {} : null);
      pins.set([]);
      if (!simulated) void Promise.all([
        Storage.getItem("roster.read.v1." + key),
        Storage.getItem("roster.pins.v1." + key),
      ]).then(([seen, savedPins]) => {
        if (!mounted || owner !== key) return;
        const saved = restorePins(savedPins, mainAgentId());
        if (savedPins === JSON.stringify(saved)) pins.set(saved);
        else setPins(saved);
        restoreRead(restoreReadState(seen));
      }).catch(() => { if (mounted && owner === key) notice.set(t("无法读取侧栏设置", "Could not load sidebar settings")); });
    }
    if (next.mainAgentId !== mainAgentId() && pins().includes(next.mainAgentId)) {
      setPins(pins().filter(id => id !== next.mainAgentId));
    }
    mainAgentId.set(next.mainAgentId);
    if (next.sequence !== state()?.sequence) {
      roster.set(next.agents);
    }
  }
  let conversationVersion = 0;
  const windowRefresh = createWindowRefresh(() => {
    const win = window.state();
    return !!win && (!win.visible || win.minimized);
  });
  let polling: Promise<void> | undefined;
  async function refresh() {
    if (!started) return;
    if (polling) return polling;
    return load(false);
  }
  async function loadOlder() {
    const version = conversationVersion;
    await polling;
    if (!mounted || version !== conversationVersion || !state()?.history?.start || polling) return;
    await load(true);
  }
  function load(older: boolean) {
    const request = readSnapshot(older).finally(() => { if (polling === request) polling = undefined; });
    polling = request;
    return request;
  }
  async function readPage(id: string, previous?: State | null, older = false, anchor = ""): Promise<State | null> {
    if (simulated) return Jelli.snapshot(id);
    const h = previous?.history;
    const cursor = previous && previous.selectedAgentId === id
      ? { sequence: previous.sequence, start: h?.start ?? 0, end: h?.end ?? 0, epoch: h?.epoch ?? 0 }
      : undefined;
    const page = await Jelli.desktopSnapshot(id, older, anchor, cursor);
    return page ? mergePage(previous, page) : null;
  }
  const { visitDestination, deferPolling } = createNavigation();
  const revision = () => state()?.sequence ?? 0;
  let routing = false;
  async function checkRoute() {
    if (!started || routing) return;
    const ticket = navigation;
    const current = () => mounted && !sending() && !searchOpen() && !taskRecord() && ticket === navigation;
    if (!current()) return;
    routing = true;
    try {
      const route = await Jelli.notificationRoute("");
      if (!route || !current()) return;
      const target = JSON.parse(route) as { agent: string; message: string };
      const opened = await visitDestination(
        () => readPage(target.agent, null, false, target.message), revision, current,
        snapshot => {
          if (snapshot.selectedAgentId !== target.agent || !snapshot.messages.some(m => m.id === target.message)) return false;
          openAgent(target.agent, snapshot);
          window.focus();
          return revealMessage(target.agent, target.message);
        },
      );
      if (opened) await Jelli.notificationRoute(route);
    } catch (error) { if (mounted) notice.set(String(error)); }
    finally { routing = false; }
  }
  async function readSnapshot(older = false) {
    const confirm = windowRefresh.beginRead();
    const requested = agentId(), version = conversationVersion, previous = state();
    try {
      const next = await readPage(requested, previous, older);
      if (!mounted || version !== conversationVersion || requested !== agentId() || previous !== state()) return ui.record("stale", "snapshot");
      connectionError.set("");
      if (!next) { confirm(); return; }
      if (next.channelEnabled) void channel.refresh(next.sequence);
      else channel.active.set(false);
      updateRoster(next);
      if (next.selectedAgentId !== previous?.selectedAgentId) {
        agentId.set(next.selectedAgentId); draft.set(Jelli.draft(next.selectedAgentId));
      }
      if (older || next.sequence !== previous?.sequence || next.selectedAgentId !== previous?.selectedAgentId || next.runningSessionCount !== previous?.runningSessionCount) {
        arrivals.update(previous, next, { older, reducedMotion: reduceMotion(), replyTo: reply()?.id });
        const input = visibleWait();
        const answer = !older && input && !reduceMotion() && previous?.selectedAgentId === next.selectedAgentId
          && firstReply(next, input);
        batch(() => {
          if (!older && previous?.selectedAgentId === next.selectedAgentId && welcome.centered()) {
            const first = next.messages.find(m => m.role === "user" && !m.replyTo && visibleMessage(m));
            if (first) welcome.depart(first.id);
          }
          if (answer) {
            diving.set({ id: answer.id, replyTo: answer.replyTo });
          }
          const before = messages();
          state.set(next);
          if (!older && previous?.selectedAgentId === next.selectedAgentId && !reply() && !reduceMotion()
              && list && !draggingMessages && !readingHistory() && appendedTail(before, messages())) {
            // NSH's automatic anchor snaps small appends before scrollToEnd runs.
            // Give the native, retargetable scroll sole ownership of this layout.
            appending.set(true);
            list.scrollToEnd({ animated: true });
            requestAnimationFrame(() => appending.set(false));
          }
        });
        ui.applied("snapshot");
      }
      confirm();
      void checkRoute();
    } catch (e) {
      const current = () => mounted && version === conversationVersion && requested === agentId() && previous === state();
      if (!current()) return;
      const main = requested && previous && await recoverRemovedAgent(previous, e, () => readPage(""));
      if (!current()) return;
      if (!main) { ui.record("failed", "snapshot"); connectionError.set(String(e)); return; }
      navigation++;
      switchConversation(main);
      forgetAgent(requested);
    }
  }
  // One outstanding long poll per window. A direct action never queues behind it.
  const { hidden } = windowRefresh;
  let wake: ReturnType<typeof setTimeout> | undefined;
  async function watch() {
    wake = undefined;
    if (!mounted) return;
    if (hidden()) {
      // A notification click can still bring this window back to a specific message.
      wake = setTimeout(watch, 5000);
      void checkRoute();
      return;
    }
    let delay = 32;
    // The next wait uses the installed page's revision. Any changes during
    // navigation wake it immediately, including after cancellation or failure.
    if (deferPolling()) { wake = setTimeout(watch, delay); return; }
    try {
      const current = state();
      if (!current || connectionError() || windowRefresh.pending()) {
        await refresh();
        if (!state() || connectionError()) delay = 1000;
      } else {
        const revision = await waitForRevision(
          () => Jelli.waitForChange(current.sequence),
          async () => { if (mounted && !hidden() && !deferPolling()) await refresh(); },
        );
        if (revision === null) delay = 1000;
        else if (mounted && !deferPolling()) {
          if (revision !== state()?.sequence && !hidden()) await refresh();
          else void checkRoute();
        }
      }
    } catch (e) {
      if (mounted) connectionError.set(String(e));
      delay = 1000;
    }
    if (mounted) wake = setTimeout(watch, delay);
  }
  async function act(work: () => Promise<void>) { notice.set(""); try { await work(); await refresh(); } catch (e) { notice.set(String(e)); } }
  async function start() {
    if (starting) return;
    starting = true; startupError.set("");
    try { await Jelli.start(); if (mounted) { started = true; await refresh(); if (!simulated) void watch(); } }
    catch (e) { if (mounted) startupError.set(String(e)); }
    finally { starting = false; }
  }
  void start();
  if (simulated) {
    const timer = setInterval(() => { if (!deferPolling()) void refresh(); }, 350);
    cleanup(() => clearInterval(timer));
  } else {
    cleanup(() => { if (wake !== undefined) clearTimeout(wake); });
    effect(() => {
      if (hidden() || !started || !windowRefresh.pending()) return;
      // Navigation can replace the page while its permission check is in flight.
      const page = state();
      if (wake !== undefined) {
        clearTimeout(wake);
        wake = setTimeout(watch, 0);
      }
      // An outstanding wait may run for another five seconds even if nothing changed.
      void Promise.resolve(polling).then(() => {
        if (mounted && page === state() && !hidden() && windowRefresh.pending()) void refresh();
      });
    });
    const focused = computed(() => window.state()?.focused);
    effect(() => { if (focused()) void checkRoute(); });
  }
  const workspaceBlocked = () => taskRecord() || change() || creating() || editing() || engineOpen() || appSettings.section() || composing() || migrating();
  const savingPermission = signal(false), importing = signal<string[]>([]);
  const permissionPending = () => savingPermission() || windowRefresh.pending();
  const slashOwner = signal(""), slashEnd = signal(0);
  const commandOwner = (inReply?: boolean) => inReply ? reply()?.id : agentId();
  const skillScope = computed(() => {
    const page = state(), owner = commandOwner(Boolean(reply()));
    if (!owner || slashOwner() !== owner || workspaceBlocked() || searchOpen() || exchange() || channel.active() || page?.setup !== "ready") return "";
    if (sending() || permissionPending() || importing().includes(owner)) return "";
    return JSON.stringify([page.selectedAgentId, owner, page.settings, page.permissionMode]);
  });
  const catalog = signal<{ scope: string; skills: AgentSkill[] } | null>(null);
  effect(() => {
    const scope = skillScope();
    catalog.set(null);
    if (!scope) return;
    let active = true;
    const apply = (skills: AgentSkill[]) => { if (active && scope === skillScope()) catalog.set({ scope, skills }); };
    void Jelli.agentSkills(agentId()).then(apply, () => apply([]));
    return () => { active = false; };
  });
  const skillsLoading = () => !!skillScope() && catalog()?.scope !== skillScope();
  const slashMatches = computed(() => {
    const result = catalog();
    if (!result || result.scope !== skillScope()) return [];
    return matchingSkills(unpackDraft(reply() ? replyDraft() : draft()).text, result.skills, slashEnd());
  });
  const pickerActive = () => skillsLoading() || slashMatches().length > 0;
  effect(() => {
    if (taskRecord() && !composing()) return keymap.bind(bindings.close, closeTaskDetail, { when: "always" });
    if (pickerActive() || workspaceBlocked() || (!searchOpen() && !exchange() && !reply() && panel() === "closed")) return;
    return keymap.bind(bindings.close, () => {
      if (searchOpen()) closeSearch();
      else if (exchange()) closeExchange();
      else if (reply()) closeReply();
      else closePanel();
    }, { when: "always" });
  });
  // RichEditor binds Cmd/Ctrl characters while focused; workspace search is
  // an app command, not an editor command.
  cleanup(keymap.bind(bindings.search, () => {
    if (workspaceBlocked() || state()?.setup === "new") return;
    if (searchOpen()) closeSearch(); else openSearch();
  }, { when: "always", overFocused: true }));
  // Windows RichEditor handles Ctrl+N itself when focused. Keep the shortcut
  // available after dismissing search, except during IME composition or dialogs.
  cleanup(keymap.bind(bindings.create, () => {
    if (!workspaceBlocked() && !searchOpen() && !reply() && !exchange()) startCreating();
  }, { when: "always", overFocused: platform.os === "windows" }));
  const threadOffset = createAnimatedValue(0);
  // Keep the first row clear of the fade at the start of either scroll viewport.
  const threadFade = 24;
  const threadDismissHeight = 20;
  const threadStyle = {
    maskImage: `linear-gradient(transparent, #ffffff24 6px, #ffffffdb 18px, white ${threadFade}px)`,
    transform: [{ translateY: threadOffset }],
  };
  let sourceTop: number | undefined, followThreadEnd = true;
  const headerHeight = 96;
  const transcriptTop = signal(headerHeight);
  // Keep the first message below the avatar at rest. Banners need their own space.
  const threadTop = () => transcriptTop() === headerHeight ? titleBarHeight : transcriptTop();
  const underlap = () => transcriptTop() === headerHeight ? headerHeight : 0;
  const chatColumn = signal({ x: 0, width: 640 });
  const width = () => viewport().width >= 1024 ? 768 : 640;
  const busy = () => ["running", "stopping"].includes(state()?.mainStatus ?? "");
  const indexed = computed(() => withContext(state()));
  const cards = computed(() => taskCards(indexed()));
  const taskDetail = signal<Awaited<ReturnType<typeof Jelli.taskDetail>> | null>(null);
  const taskDetailError = signal(""), taskDetailDraft = signal("");
  // A send can outlive the sidebar that started it.
  const pendingFollowUps = signal<string[]>([]);
  const taskDetailBusy = computed(() => pendingFollowUps().includes(taskRecord()?.id ?? ""));
  const requestOpen = signal(false), historyOpen = signal(false);
  const resultOpen = signal(false), linkError = signal("");
  const taskDrafts = new Map<string, string>();
  type TaskOrigin = { owner: string; profile: boolean; anchor?: { id: string; offset: number } };
  let taskOrigin: TaskOrigin | undefined;
  const taskSummary = computed(() => {
    const detail = taskDetail();
    return detail ? taskRecordSummary(detail.task, detail.messages) : null;
  });
  // Deliveries can arrive without a change of status or revision.
  const taskRecordVersion = computed(() => {
    const record = taskRecord();
    if (!record) return "";
    const view = state();
    const task = view?.tasks.find(item => item.id === record.id);
    if (!view || !task) return "";
    return JSON.stringify([task.revision, task.turn, task.status, task.result, task.review, task.error,
      taskDeliveryIds(view, record.id)]);
  });
  effect(() => {
    const record = taskRecord();
    if (!record) return;
    taskRecordVersion();
    let current = true;
    void Jelli.taskDetail(record.owner, record.id).then(detail => {
      if (current) taskDetail.set(detail);
    }, error => {
      if (current) taskDetailError.set(localizeError(String(error)));
    });
    return () => { current = false; };
  });
  function clearTaskDetail() {
    const record = taskRecord();
    if (record) {
      if (taskDetailDraft()) taskDrafts.set(record.id, taskDetailDraft());
      else taskDrafts.delete(record.id);
    }
    requestOpen.set(false); historyOpen.set(false); resultOpen.set(false); linkError.set("");
    taskRecord.set(null); taskDetail.set(null); taskDetailError.set("");
    taskDetailDraft.set("");
    taskOrigin = undefined;
  }
  function closeTaskDetail() {
    const origin = taskOrigin;
    const ticket = ++navigation;
    clearTaskDetail();
    highlightedMessage.set("");
    if (!origin) return;
    const { owner, anchor } = origin;
    const restore = () => {
      panel.set(origin.profile ? "profile" : "closed");
      setTimeout(() => {
        if (!mounted || ticket !== navigation || !list) return;
        if (!anchor) list.scrollToEnd({ animated: false });
        else {
          const index = grouped().indexOf(anchor.id);
          if (index >= 0) list.scrollToIndex({ index, viewOffset: -anchor.offset, animated: false });
        }
      }, 0);
    };
    if (owner === agentId() && (!anchor || grouped().indexOf(anchor.id) >= 0)) return restore();
    // The original reading position may be outside the page loaded for this task.
    const current = () => mounted && navigation === ticket && !sending() && !taskRecord();
    void visitDestination(() => readPage(owner, null, false, anchor?.id), revision, current, page => {
      if (page.selectedAgentId !== owner) return false;
      if (owner !== agentId()) switchConversation(page);
      else { updateRoster(page); state.set(page); }
      restore();
      return true;
    }).catch(error => { if (current()) notice.set(localizeError(String(error))); });
  }
  async function openTaskDetail(id: string, message?: string) {
    if (sending() || taskDetailBusy() || taskRecord()?.id === id) return;
    const owner = agentId(), ticket = ++navigation;
    const origin = taskOrigin ?? { owner, profile: panel() === "profile", anchor: positions.get(owner) };
    const current = () => mounted && ticket === navigation && owner === agentId() && !sending() && panel() === "profile";
    const show = (target?: string) => {
      clearTaskDetail();
      taskOrigin = origin;
      panel.set("closed"); reply.set(null); exchange.set(null);
      taskDetailDraft.set(taskDrafts.get(id) ?? "");
      taskRecord.set({ owner: agentId(), id });
      highlightedMessage.set("");
      if (target) {
        const active = taskRecord();
        void revealMessage(agentId(), target).then(found => {
          if (!found && active === taskRecord()) linkError.set(t("未找到原聊天记录。", "Original chat unavailable."));
        });
      } else linkError.set(t("未找到原聊天记录。", "Original chat unavailable."));
    };
    if (message) return show(message);
    try {
      const opened = await visitDestination(() => readTaskPage(owner, id, current), revision, current, ({ page, target }) => {
        if (!page.messages.some(m => m.id === target)) return false;
        openAgent(page.selectedAgentId, page);
        show(target);
        return true;
      });
      if (!opened && current()) show();
    } catch (error) {
      if (current()) { show(); linkError.set(localizeError(String(error))); }
    }
  }
  async function followUpTask() {
    const record = taskRecord(), draft = taskDetailDraft();
    if (!record || record.owner !== agentId() || taskDetail()?.task.id !== record.id || !draft.trim() || taskDetailBusy()) return;
    pendingFollowUps.set([...pendingFollowUps(), record.id]); taskDetailError.set("");
    try {
      await Jelli.continueTask(record.owner, record.id, draft.trim());
      if (record.id === taskRecord()?.id && draft === taskDetailDraft()) taskDetailDraft.set("");
      if (taskDrafts.get(record.id) === draft) taskDrafts.delete(record.id);
      await refresh();
    } catch (error) {
      if (record.id === taskRecord()?.id) taskDetailError.set(localizeError(String(error)));
    } finally {
      pendingFollowUps.set(pendingFollowUps().filter(id => id !== record.id));
    }
  }
  const localMessages = computed(() => state()?.messages ?? []);
  const localWindow = computed(() => {
    const h = state()?.history;
    return h?.start ? h.localCount : 0;
  });
  const timeline = computed(() => exchangeTimeline(localMessages(), localWindow(), m => timestamp(m.at) ?? 0));
  const visibleMessage = (m: Message) =>
    m.text || m.content?.length || (m.role === "user" && ["paused", "unconfirmed", "failed", "interrupted"].includes(m.status)) || cards().has(m.id) || Boolean(creationLink(m, state()?.agents ?? []));
  const exchangeMessages = computed(() => {
    const older = state()?.history?.context.filter(m => peerOf(m, agentId())) ?? [];
    const rows = timeline().all.filter(visibleMessage);
    if (!older.length) return rows;
    return [...older, ...rows].sort((a, b) => (timestamp(a.at) ?? 0) - (timestamp(b.at) ?? 0));
  });
  const grouped = computed(() => groupExchanges(timeline().page.filter(visibleMessage), agentId()));
  const messages = () => grouped().rows;
  const threadMessages = computed(() => {
    const prior = state()?.history?.context ?? [];
    return prior.length ? [...prior.filter(visibleMessage), ...messages()] : messages();
  });
  const byId = computed(() => new Map(threadMessages().filter(m => !peerOf(m, agentId())).map(m => [m.id, m])));
  // Consecutive replies to one message share the same inline excerpt.
  const excerpts = computed(() => {
    const timeline = messages(), roots = byId();
    return new Map(timeline.flatMap((m, i) => {
      const original = roots.get(m.replyTo);
      return original?.text && timeline[i - 1]?.replyTo !== m.replyTo ? [[m.id, original] as const] : [];
    }));
  });
  const repliesByRoot = computed(() => {
    const index = new Map<string, Message[]>();
    const me = agentId();
    for (const m of messages()) {
      if (!m.replyTo || peerOf(m, me)) continue;
      const group = index.get(m.replyTo);
      if (group) group.push(m);
      else index.set(m.replyTo, [m]);
    }
    return index;
  });
  const earlier = createThreadHistory(() => {
    const root = reply(), h = state()?.history;
    if (!root || !h?.start || !h.context.some(m => m.id === root.id)) return;
    return { agent: agentId(), root: root.id, epoch: h.epoch, boundary: h.start,
      lazy: (repliesByRoot().get(root.id)?.length ?? 0) > 24 };
  }, Jelli.threadPage, () => { void refresh(); }, error => notice.set(error));
  const threadRows = computed(() => {
    const root = reply();
    if (!root) return [];
    const page = earlier.page();
    const prior = page?.messages.filter(visibleMessage) ?? [];
    const replies = repliesByRoot().get(root.id) ?? [];
    const first = byId().get(root.id) ?? root;
    const more = page ? page.start > 0 : earlier.current()?.lazy;
    return more ? [...prior, ...replies] : [first, ...prior, ...replies];
  });
  // Short threads shrink to fit between the dismissal targets. Lists need a bounded viewport.
  const longThread = computed<boolean>(previous =>
    useThreadList(threadRows().length, followThreadEnd, previous, Boolean(earlier.current())));
  const tasks = () => [...(state()?.tasks ?? [])].reverse();
  const runningTasks = computed(() => connectionError() ? [] : tasks().filter(t =>
    t.assigneeId === agentId() && canStopTask(t.status) && t.title.trim()
  ));
  const appearance = (id: string) => roster().find(a => a.id === id);
  function agentMascot(id: string): Mascot {
    const kind = appearance(id)?.mascot;
    return kind && Object.prototype.hasOwnProperty.call(mascots, kind) ? kind as Mascot : mascotForAgent(id, state()?.rosterId || mainAgentId());
  }
  function agentPhoto(id: string) {
    const avatarId = appearance(id)?.avatarId;
    return avatarId ? Jelli.avatarPath(avatarId) : undefined;
  }
  const agentTint = (id: string) => mascotTint(agentMascot(id), appearance(id)?.tint);
  const orderApprovals = createApprovalQueue();
  const approvals = computed(() => orderApprovals(state()?.approvals.filter(a => a.status === "pending") ?? []));
  let navigation = 0;
  const deciding = signal("");
  effect(() => {
    if (deciding() && deciding() !== approvals().first?.id) deciding.set("");
  });
  async function decide(id: string, choice: Decision) {
    const owner = agentId();
    if (connectionError() || deciding() || approvals().first?.id !== id) return ui.record("blocked", "approval");
    deciding.set(id);
    notice.set("");
    try {
      if (choice === "session") await Jelli.approveForSession(owner, id);
      else await Jelli.approve(owner, id, choice === "once");
      // The daemon queues the reply. Keep this card disabled until the snapshot advances.
      await refresh();
    } catch (error) {
      ui.record("failed", "approval");
      if (deciding() === id) {
        deciding.set("");
        notice.set(String(error));
      }
    }
  }
  function openAgent(id: string, ready?: State) {
    if (sending()) return ui.record("blocked", "sending");
    const ticket = ++navigation;
    rosterOpen.set(false); searchOpen.set(false); searchQuery.set("");
    if (agentId() === id) {
      acknowledge(id);
      channel.active.set(false); exchange.set(null);
      ui.record("state", "agent");
      if (ready && ready.sequence >= (state()?.sequence ?? 0)) { updateRoster(ready); state.set(ready); }
      return;
    }
    const cached = recent.get(id);
    if (ready) switchConversation(ready);
    else if (cached && cached.sequence === state()?.sequence) {
      switchConversation(cached);
      void refresh();
    } else {
      // Leave the current conversation intact until its replacement is ready.
      // This request must not queue behind the previous agent's periodic poll.
      const current = () => mounted && ticket === navigation && !sending();
      void visitDestination(
        async () => (await readPage(id, cached, false, positions.get(id)?.id)) ?? cached ?? null,
        revision, current, next => {
          if (next.selectedAgentId !== id) return false;
          switchConversation(next);
          return true;
        },
      ).then(opened => {
        if (!opened && current()) { ui.record("failed", "agent"); notice.set("找不到这位助手"); }
      }).catch(e => { if (current()) { ui.record("failed", "agent"); notice.set(String(e)); } });
    }
  }
  const conversationOpacity = createAnimatedValue(1);
  function switchConversation(next: State) {
    const previous = state(), id = next.selectedAgentId;
    recent.delete(id);
    if (previous && previous.selectedAgentId !== id) {
      recent.set(previous.selectedAgentId, previous);
      if (recent.size > 5) recent.delete(recent.keys().next().value!);
    }
    conversationVersion++;
    polling = undefined;
    arrivals.clear();
    batch(() => {
      clearTaskDetail();
      channel.active.set(false); exchange.set(null); engineOpen.set(false); migrating.set(false);
      updateRoster(next);
      acknowledge(id);
      diving.set(null); pendingSend.set(null);
      slashOwner.set("");
      agentId.set(id); state.set(next); draft.set(Jelli.draft(id)); reply.set(null);
      panel.set("closed"); notice.set(""); connectionError.set("");
    });
    if (previous && previous.selectedAgentId !== id && !reduceMotion()) {
      conversationOpacity.set(.28);
      conversationOpacity.timing(1, { duration: 160, easing: Easing.out(Easing.cubic) });
    } else conversationOpacity.set(1);
    ui.applied("agent");
  }
  const searchOffset = createAnimatedValue(0);
  function openSearch() {
    ++navigation;
    ++searchNavigation;
    if (workspaceBlocked()) return ui.record("blocked", "search");
    prepareSearch(searchQuery());
    searchOffset.set(reduceMotion() ? 0 : -8);
    searchOpen.set(true);
    if (!reduceMotion()) searchOffset.timing(0, { duration: 140, easing: Easing.out(Easing.cubic) });
    ui.applied("search");
  }
  const searchFrame = computed(() => {
    const { width, height } = viewport();
    const w = Math.min(560, width - 24);
    return { left: (width - w) / 2, width: w,
      top: Math.max(16, Math.min(height * 0.12, height - 160)) };
  });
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
  type Hit = Awaited<ReturnType<typeof Jelli.workspaceSearch>>[number];
  const searchGroups = () => [
    ["agent", "Agent"], ["message", t("历史消息", "Messages")], ["task", t("事项", "Tasks")], ["file", t("文件", "Files")],
  ] as const;
  const searchResults = signal<{ hits: Hit[]; capped: boolean }>({ hits: [], capped: false }), searchError = signal(""), loadingSearch = signal(false);
  // Opening or clearing search uses the roster without a desktop round trip.
  const results = computed<Hit[]>(() => searchQuery().trim() ? searchResults().hits :
    roster().map(a => ({ kind: "agent", agentId: a.id, id: a.id, title: a.name, context: a.name })));
  const selectedHit = signal(""), highlightedMessage = signal("");
  const hitKey = (h: Hit) => JSON.stringify([h.kind, h.agentId, h.id]);
  const searchRowHeight = 46, searchHeadingHeight = 30;
  const searchListHeight = computed(() =>
    Math.max(0, Math.min(350, viewport().height - searchFrame().top - 78, viewport().height * 0.62)));
  const hitIndex = () => Math.max(0, results().findIndex(h => hitKey(h) === selectedHit()));
  const searchRevision = computed(() => state()?.sequence);
  let searchList: ListRef | undefined, searchNavigation = 0;
  let lastQuery: string | undefined;
  function prepareSearch(query: string) {
    if (searchOpen() && query === searchQuery()) return;
    if (lastQuery !== query) { searchResults.set({ hits: [], capped: false }); selectedHit.set(""); searchNavigation++; }
    lastQuery = query;
    loadingSearch.set(Boolean(query.trim())); searchError.set("");
    searchQuery.set(query);
  }
  let refreshSearch: (() => void) | undefined;
  effect(() => {
    if (!searchOpen()) return;
    const query = searchQuery();
    if (!query.trim()) return;
    const search = scheduleSearch(
      () => Jelli.workspaceSearch(query, searchLimit + 1),
      found => {
        searchResults.set(searchPage(found, searchGroups()));
        searchError.set(""); loadingSearch.set(false);
      },
      error => { searchResults.set({ hits: [], capped: false }); searchError.set(String(error)); loadingSearch.set(false); },
    );
    refreshSearch = search.refresh;
    return () => { search.stop(); refreshSearch = undefined; };
  });
  effect(() => { if (searchOpen()) { searchRevision(); refreshSearch?.(); } });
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
    const up = keymap.bind(bindings.up, () => moveHit(-1), { when: "always" });
    const down = keymap.bind(bindings.down, () => moveHit(1), { when: "always" });
    return () => { up(); down(); };
  });
  async function revealMessage(owner: string, id: string) {
    reply.set(null); panel.set("closed");
    const ticket = navigation;
    // Switching agents or leaving the requests channel mounts a new list.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (!mounted || ticket !== navigation || agentId() !== owner || !list) return false;
    const index = grouped().indexOf(id);
    if (index < 0) return false;
    list.scrollToIndex({ index, viewPosition: 0.5, animated: false });
    highlightedMessage.set(id);
    return true;
  }
  async function readTaskPage(agent: string, taskId: string, current: () => boolean) {
    // A delegated task may only have an inline card in the requester's chat.
    // An old card in the context index needs its own page before we can scroll.
    const findCard = (page: State) =>
      [...taskCards(withContext(page))].find(([, card]) => card.task.id === taskId)?.[0];
    let page = await readPage(agent);
    if (!current() || !page) return null;
    let target = findCard(page);
    if (!target) {
      const requester = page.tasks.find(task => task.id === taskId)?.requesterId;
      if (!requester || requester === agent) return null;
      page = await readPage(requester);
      if (!current() || !page) return null;
      target = findCard(page);
    }
    if (!target) return null;
    if (!page.messages.some(m => m.id === target)) {
      page = await readPage(page.selectedAgentId, null, false, target);
      if (!page || findCard(page) !== target) return null;
    }
    return { page, sequence: page.sequence, target };
  }
  async function openHit(hit: Hit | undefined) {
    if (!hit || composing() || sending()) return;
    selectedHit.set(hitKey(hit));
    const ticket = ++searchNavigation, query = searchQuery(), owner = agentId();
    const current = () => mounted && ticket === searchNavigation && searchOpen() && query === searchQuery() && owner === agentId() && !sending();
    try {
      if (hit.kind === "file") {
        const present = await fileStillMatches(hit, limit => Jelli.workspaceSearch(query, limit));
        if (!current()) return;
        if (!present) throw new Error(t("这份文件已移除", "This file was removed"));
        await Jelli.previewMedia(hit.id);
        return;
      }
      const opened = await visitDestination(async () => {
        if (hit.kind === "task") return readTaskPage(hit.agentId, hit.id, current);
        const anchor = hit.kind === "message" ? hit.id : positions.get(hit.agentId)?.id;
        const page = await readPage(hit.agentId, null, false, anchor);
        if (!page || page.selectedAgentId !== hit.agentId) return null;
        return { page, sequence: page.sequence, target: hit.kind === "message" ? hit.id : "" };
      }, revision, current, ({ page, target }) => {
        if (target && !page.messages.some(m => m.id === target)) return false;
        openAgent(page.selectedAgentId, page);
        searchQuery.set(query);
        if (target) return revealMessage(page.selectedAgentId, target);
        reply.set(null);
        panel.set("closed");
        return true;
      });
      if (!opened && current()) throw new Error(t("这条结果已移除", "This result was removed"));
    } catch (e) { if (current()) searchError.set(String(e)); }
  }
  function startCreating() {
    if (sending() || state()?.setup !== "ready") return ui.record("blocked", "add");
    const all = Object.keys(mascots) as Mascot[];
    const used = new Set(roster().map(a => agentMascot(a.id)));
    const unused = all.filter(m => !used.has(m));
    const options = unused.length ? unused : all;
    creating.set(options[Math.floor(Math.random() * options.length)]);
    ui.record("state", "add");
  }
  const rosterBackground = () => dark() ? c.sidebar : compact() ? "#f5f5f5" : "#f7f7f7";
  const rosterFade = 24;
  const shortRail = () => compact() && viewport().height < 380;
  function SidebarIcon(p: { kind: "add" | "search" | "collapse" | "settings" | "github"; label: string; onPress: () => void; id?: string }) {
    const paths = { add: "M5 11h12M11 5v12", search: "M14.5 9.5a5 5 0 1 1-10 0a5 5 0 0 1 10 0M13 13L17 17", collapse: "M5 6h12v10H5ZM8 6v10", settings: gear16, github: markGithub16 };
    const path = new Path2D(paths[p.kind]);
    const round = () => !compact() && (p.kind === "search" || p.kind === "add");
    const footer = p.kind === "settings" || p.kind === "github";
    const size = p.kind === "settings" ? 19 : p.kind === "github" ? 17 : 22;
    return <Button testID={p.id} accessibilityLabel={p.label} onPress={() => ui.press(p.kind, p.onPress)}
      tooltip={<ActionTip label={p.label} placement={compact() ? "right" : footer ? "top" : "bottom"}
        shortcut={p.kind === "add" ? keys.create : p.kind === "search" ? keys.search : undefined} />}
      hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 2, borderColor: c.accent }} style={{ width: compact() ? 38 : 36, height: shortRail() ? 28 : compact() && !footer ? 38 : 36, borderRadius: compact() ? 10 : 18, alignItems: "center", justifyContent: "center",
        backgroundColor: round() ? c.card : "transparent", borderWidth: round() && !dark() ? 0.5 : 0, borderColor: "#eaeaea" }}>
      <Canvas style={{ width: size, height: size }} draw={cx => {
        if (footer) {
          cx.fillStyle = dark() ? "#B8B6BE" : "#65636B";
          cx.scale(size / 16, size / 16);
          cx.fill(path);
        } else {
          cx.strokeStyle = p.kind === "collapse" ? c.muted : dark() ? c.text : "#3c3c3c";
          cx.lineWidth = p.kind === "collapse" ? 1.15 : 1.3;
          cx.lineCap = "round";
          cx.lineJoin = "round";
          cx.stroke(path);
        }
      }} />
    </Button>;
  }
  function agentMenu(target: Agent) {
    const main = appearance(mainAgentId())!;
    const id = target.id, unread = rosterMarker(target, read(), false) === "unread";
    const valid = (agent: Agent) => {
      if (appearance(agent.id) && mainAgentId() === main.id) return true;
      notice.set(t("Agent 列表已更改，请重新打开菜单", "The agent list changed. Reopen the menu."));
      return false;
    };
    return { target,
      main, agents: roster(), pinned: pins().includes(id), unread, ready: !!read(),
      mark: () => {
        if (valid(target)) setRead({ ...read(), [id]: unread ? target.lastIncomingId || "" : manualUnread });
      },
      pin: () => {
        if (valid(target)) setPins(pins().includes(id) ? pins().filter(key => key !== id) : [...pins(), id]);
      },
      edit: () => { if (valid(target)) editing.set(appearance(id)!); },
      confirm: (value: AgentChange) => { if (valid(value.target)) change.set(value); },
    };
  }
  function forgetAgent(id: string) {
    recent.delete(id);
    positions.delete(id);
    if (pins().includes(id)) setPins(pins().filter(key => key !== id));
    const seen = read();
    if (seen && Object.hasOwn(seen, id)) {
      const remaining = { ...seen };
      delete remaining[id];
      setRead(remaining);
    }
  }
  async function applyChange(value: AgentChange) {
    const id = value.target.id;
    if (mainAgentId() !== value.main.id || appearance(id)?.name !== value.target.name ||
        appearance(value.main.id)?.name !== value.main.name) {
      throw new Error(t("Agent 列表已更改，请重新打开菜单", "The agent list changed. Reopen the menu."));
    }
    if (value.kind === "main") await Jelli.setMainAgent(id);
    else {
      await Jelli.deleteAgent(id);
      navigation++;
      if (agentId() === id) {
        const main = await readPage("");
        if (main && agentId() === id) switchConversation(main);
      }
    }
    await polling;
    await refresh();
    if (value.kind === "delete" && !appearance(id)) forgetAgent(id);
  }
  function RosterTools() {
    return <>
      <SidebarIcon kind="collapse" label={compact() ? t("展开侧栏", "Expand sidebar") : t("收起侧栏", "Collapse sidebar")} onPress={toggleRosterSize} />
      <If when={!compact()}><SearchTool /></If>
      <If when={state()?.setup === "ready"}><SidebarIcon kind="add" label={t("新建 Agent", "New agent")} onPress={startCreating} /></If>
      <If when={compact()}><SearchTool /></If>
    </>;
  }
  function SearchTool() {
    return <SidebarIcon kind="search" label={t("搜索工作区", "Search workspace")} onPress={() => { openSearch(); }} />;
  }
  function ChannelEntry() {
    return <If when={state()?.setup === "ready" && state()?.channelEnabled}>
      <Button testID="channel-entry" accessibilityLabel={t("请示频道", "Requests")} disabled={sending()} onPress={() => ui.press("channel", () => {
        navigation++; panel.set("closed"); exchange.set(null); reply.set(null); rosterOpen.set(false); void channel.open();
      })} hoverStyle={{ backgroundColor: channel.active() ? c.rosterSelected : c.rosterHover }}
        style={{ ...row, justifyContent: compact() ? "center" : "flex-start", backgroundColor: channel.active() ? c.rosterSelected : "transparent", paddingHorizontal: compact() ? 2 : 10, minHeight: shortRail() ? 28 : compact() ? 36 : 42, borderRadius: 12 }}>
        <Text style={{ color: c.muted, fontSize: 18 }}>#</Text>
        <If when={!compact()}><Text style={{ flex: 1, color: c.text, fontSize: 15, fontWeight: "500" }}>{t("请示频道", "Requests")}</Text></If>
        <If when={state()?.channelPending}><Text style={{ color: c.muted, fontSize: 13 }}>{state()?.channelPending}</Text></If>
      </Button>
    </If>;
  }
  const firstRegular = computed(() => others().find(a => !pins().includes(a.id))?.id);
  function AgentEntry(p: { agent: () => Agent; primary?: boolean; result?: boolean }) {
    const small = () => compact() && !p.result;
    // Keep the original layout slot so text and notification dots stay anchored.
    const slot = () => p.primary && !small() ? 64 : 42;
    const size = () => p.result ? slot() : small() ? 54 : p.primary ? 72 : 48;
    const inset = () => (slot() - size()) / 2;
    const pointer = signal<{ x: number; y: number } | undefined>(undefined);
    function track({ position }: { position: { x: number; y: number } }) {
      const radius = size() / 2;
      const centerX = small() ? 26 : p.primary ? 54 : 31;
      const centerY = small() ? 26 : p.primary ? 42 : 33;
      pointer.set({ x: (position.x - centerX) / radius, y: (position.y - centerY) / radius });
    }
    const waiting = () => state()?.attention.find(item => item.agentId === p.agent().id);
    const marker = () => rosterMarker(p.agent(), read(), Boolean(waiting()));
    const reason = () => waiting()?.kind === "task" ? t("需要核查", "Needs review") : t("需要你确认", "Needs approval");
    const label = () => {
      const name = t(`打开 ${p.agent().name}`, `Open ${p.agent().name}`);
      if (marker() === "pending") return name + " · " + reason();
      return marker() === "unread" ? name + t(" · 未读", " · Unread") : name;
    };
    const dotColor = () => marker() === "pending" ? (dark() ? "#E2C365" : "#B89330") : (dark() ? "#69A9FF" : "#3687E5");
    const preview = () => waiting()?.kind === "approval" ? reason() : p.agent().lastMessage;
    const selected = () => !channel.active() && agentId() === p.agent().id;
    return <AgentMenu disabled={!appearance(mainAgentId())} onOpen={() => mainInput?.blur()} trigger={<Button onMouseEnter={track} onMouseMove={track} onMouseLeave={() => pointer.set(undefined)} testID={`${p.result ? "search-agent" : "agent"}-${p.agent().name}`} accessibilityLabel={label()} onPress={() => ui.press("agent", () => openAgent(p.agent().id))}
      tooltip={small() ? <Tooltip placement="right" delay={220} style={{ width: 268, paddingHorizontal: 10, paddingVertical: 9, gap: 4,
        borderRadius: 13, borderWidth: 1, borderColor: c.line, backgroundColor: c.card, boxShadow: "0 4px 14px rgba(0,0,0,0.10)" }}>
        <View testID={`agent-preview-${p.agent().name}`} style={{ ...row, gap: 5 }}>
          <Avatar id={`preview-avatar-${p.agent().id}`} name={p.agent().name} photo={agentPhoto(p.agent().id)} mascot={agentMascot(p.agent().id)} tint={agentTint(p.agent().id)} size={18} state={rosterState(p.agent())} static />
          <Text style={{ flexShrink: 1, color: c.text, fontSize: 14, fontWeight: "600", numberOfLines: 1 }}>{p.agent().name}</Text>
        </View>
        <If when={preview()}><Text style={{ color: c.muted, fontSize: 14, lineHeight: 19, numberOfLines: 2 }}>{preview()}</Text></If>
      </Tooltip> : undefined}
      hoverStyle={{ backgroundColor: selected() ? c.rosterSelected : c.rosterHover }} focusVisibleStyle={{ borderWidth: 2, borderColor: c.accent }}
      style={{ flexDirection: p.primary || small() ? "column" : "row", alignItems: "center", gap: 9, padding: small() ? 5 : 10, minHeight: small() ? 52 : 66, borderRadius: small() ? 13 : 16, backgroundColor: selected() ? c.rosterSelected : "transparent", alignSelf: p.primary || small() ? "center" : "stretch", width: small() ? 52 : p.primary ? 108 : undefined }}>
      <View style={{ width: slot(), height: slot() }}>
        <View style={{ position: "absolute", top: inset(), left: inset() }}>
          <Avatar id={`roster-avatar-${p.agent().id}`} name={p.agent().name} photo={agentPhoto(p.agent().id)} mascot={agentMascot(p.agent().id)} tint={agentTint(p.agent().id)} size={size()} state={rosterState(p.agent())} rosterPointer={pointer()} pauseIdle />
        </View>
        <If when={marker() && (small() || p.primary)}><View testID={`corner-${marker()}-${p.agent().id}`} style={{ position: "absolute", right: 1, bottom: 1, width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: selected() ? c.rosterSelected : rosterBackground(), backgroundColor: dotColor() }} /></If>
      </View>
      <If when={!small()}><View style={{ flex: p.primary ? undefined : 1, gap: 4 }}>
        <Text style={{ color: c.text, fontSize: p.primary ? 14 : 15, fontWeight: "500", numberOfLines: 1 }}>{p.agent().name}</Text>
        <If when={!p.primary && preview()}><Text style={{ color: c.rosterMuted, fontSize: 13, numberOfLines: 1 }}>{preview()}</Text></If>
      </View></If>
      <If when={marker() && !small() && !p.primary}><View testID={`trailing-${marker()}-${p.agent().id}`} style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor() }} /></If>
    </Button>}>
      <AgentActions options={() => agentMenu(p.agent())} />
    </AgentMenu>;
  }
  function agentName(id: string | undefined) {
    return state()?.agents.find(a => a.id === id)?.name;
  }
  function identity(id: string) {
    return { name: agentName(id) ?? t("已移除的 Agent", "Removed agent"), photo: agentPhoto(id), mascot: agentMascot(id), tint: agentTint(id) };
  }
  // Estimate a single line (text + bubble insets + row padding). Reserving
  // the same space for the swimmer keeps the bottom anchor during handoff.
  const replyHeight = () => appSettings.fontSize() + 6 + 2 * (9 + 7);
  function Conversation(p: { owner: string }) {
    const owner = p.owner, anchor = positions.get(owner);
    const index = anchor ? grouped().indexOf(anchor.id) : -1;
    let measurement = 0;
    return (
      <List testID="messages" footer={() => <View style={{ height: taskInset(false) }} />} ref={ref => {
        list = ref;
        draggingMessages = false;
        readingHistory.set(index >= 0);
        if (anchor && index >= 0) ref.scrollToIndex({ index, viewOffset: -anchor.offset, animated: false });
      }} onLoadMoreAtStart={() => { void loadOlder(); }} each={messages()} keyExtractor={m => m.id} estimatedItemSize={replyHeight()} initialScrollAtEnd={index < 0}
      onScrollDragStart={() => { draggingMessages = true; }} onScrollDragEnd={() => { draggingMessages = false; }}
      onScroll={e => {
        if (owner !== agentId() || !list) return;
        const token = ++measurement;
        if (e.offset.y + e.size.height >= e.contentSize.height - 60) {
          readingHistory.set(false);
          positions.delete(owner);
          return;
        }
        readingHistory.set(true);
        const rows = messages(), ref = list;
        void ref.measureScrollPosition().then(at => {
          if (at && token === measurement && list === ref && rows[at.index])
            positions.set(owner, { id: rows[at.index].id, offset: at.offset });
        });
      }} maintainVisibleContentPosition={appending() ? undefined : { autoscrollToBottomThreshold: 60, animated: !reduceMotion() }} style={{ flex: 1, opacity: conversationOpacity, marginTop: -underlap() }} contentStyle={{ paddingTop: underlap() + 10, paddingBottom: 12 + waitInset(false) }}>{item =>
        <If when={peerOf(item(), agentId())} else={<MessageRow message={item} />}>
          <ExchangeLink message={item} me={agentId()} count={grouped().counts.get(item().id) ?? 1} identity={identity} open={target => exchange.set(target)} />
        </If>
      }</List>
    );
  }
  function closeExchange() {
    const anchor = exchange()?.anchor;
    exchange.set(null);
    if (anchor) {
      const ticket = navigation, owner = agentId();
      setTimeout(() => {
        if (!mounted || ticket !== navigation || owner !== agentId() || exchange()) return;
        const index = grouped().indexOf(anchor);
        if (index >= 0) list?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
      }, 0);
    }
  }
  // Keep the chat endpoint fixed as the panel takes space from the column.
  const avatarOrigin = signal({ owner: "", x: 0, y: 0, size: 68 });
  function chatAvatarPosition(left: number) {
    const centered = welcome.centered();
    const hint = centered && welcome.visible() ? (welcome.width() + 18) / 2 : 0;
    return { owner: agentId(), x: (viewport().width + left) / 2 - hint,
      y: welcome.top() + (centered ? 36 : 41), size: centered ? 102 : 68 };
  }
  function openProfile() {
    if (!traveling()) avatarOrigin.set(chatAvatarPosition(edges().left));
    panel.set("profile");
    ui.record("state", "profile");
  }
  const traveling = () => avatarOrigin().owner === agentId() && edges().profile > 0 && edges().right < edges().profile;
  function avatarPath() {
    const { right, profile } = edges();
    const t = profile ? right / profile : 0;
    const origin = panel() === "profile" ? avatarOrigin() : chatAvatarPosition(layout().left);
    const x = origin.x + (viewport().width - profile / 2 - origin.x) * t;
    const y = origin.y + (76 - origin.y) * t - 32 * t * (1 - t);
    return { left: x - 38, top: y - 38, transform: [{ scale: (origin.size * (1 - t) + 76 * t) / 76 }] };
  }
  function closePanel() { panel.set("closed"); mainInput?.focus(); }
  function animateThread(y: number) {
    if (sourceTop === undefined) return;
    const distance = sourceTop - threadTop() - y - threadFade - 7;
    sourceTop = undefined;
    if (!reduceMotion()) {
      threadOffset.set(distance);
      threadOffset.timing(0, { duration: 280, easing: Easing.out(Easing.cubic) });
    }
  }
  function closeReply() { arrivals.clear(); reply.set(null); mainInput?.focus(); }
  async function quote(m: Message, anchor: ViewRef | undefined) {
    const root = byId().get(m.replyTo) ?? m, owner = agentId();
    const origin = reduceMotion() ? undefined : await anchor?.measure();
    if (owner !== agentId()) return;
    sourceTop = origin?.pagePosition.y;
    followThreadEnd = true;
    threadOffset.set(0);
    clearTaskDetail(); panel.set("closed"); replyDraft.set(Jelli.draft(root.id)); reply.set(root);
  }
  function edit(text: string, inReply = false, files = unpackDraft(inReply ? replyDraft() : draft()).files, picks?: Picked[]) {
    const value = packDraft(text, files, picks);
    const key = inReply ? reply()?.id : agentId();
    if (!key) return;
    if (inReply) replyDraft.set(value); else draft.set(value);
    try { drafts.save(key, value); } catch (e) { notice.set(String(e)); }
  }
  async function send(inReply = false) {
    const original = inReply ? replyDraft() : draft(), key = inReply ? reply()?.id : agentId();
    const { text, files } = unpackDraft(original);
    const value = [text.trim(), files].filter(Boolean).join("\n\n");
    if (!key || !value) return ui.record("blocked", "empty");
    if (importing().includes(key)) return ui.record("blocked", "loading");
    if (permissionPending()) return ui.record("blocked", windowRefresh.pending() ? "refresh" : "permission");
    if (sending() || recovering()) return ui.record("blocked", "sending");
    if (state()?.setup !== "ready") return ui.record("blocked", "setup");
    navigation++;
    const request = { id: Jelli.newId(), agent: agentId(), replyTo: inReply ? key : "" };
    batch(() => { diving.set(null); pendingSend.set(request); });
    sending.set(true); notice.set("");
    const fromHistory = !inReply && readingHistory();
    const complete = drafts.beginSend(key);
    try {
      const aid = agentId();
      await appSettings.modeReady;
      await Jelli.send(aid, request.id, value, request.replyTo, appSettings.sendMode());
      const clearSentDraft = () => {
        if (!complete(true)) return;
        if (!inReply && agentId() === aid) draft.set("");
        else if (inReply && reply()?.id === key) replyDraft.set("");
      };
      // Collapsing an attachment before the row arrives pulls history down
      // into the newly exposed viewport. Keep it until the fresh snapshot.
      const deferCollapse = files && !inReply;
      if (!deferCollapse) clearSentDraft();
      try {
        if (polling) await polling;
        await refresh();
      } finally {
        if (deferCollapse) clearSentDraft();
      }
      if (agentId() !== aid || (inReply ? reply()?.id !== key : reply())) return;
      // The list already follows appends near its end. Only scroll explicitly
      // when sending from history, so the arrival has a single moving anchor.
      if (inReply) {
        if (!followThreadEnd) replyList?.scrollToEnd({ animated: !reduceMotion() });
        replyInput?.focus();
      } else {
        if (fromHistory && readingHistory() && !draggingMessages) list?.scrollToEnd({ animated: !reduceMotion() });
        mainInput?.focus();
      }
    } catch (e) { ui.record("failed", "send"); notice.set(String(e)); } finally { complete(false); pendingSend.set(null); sending.set(false); }
  }
  async function attach(inReply: boolean, load: () => Promise<string>) {
    const key = inReply ? reply()?.id : agentId();
    if (!key) return;
    importing.set([...importing(), key]);
    try {
      notice.set("");
      const files = await load();
      if (!files) return;
      const current = unpackDraft(Jelli.draft(key));
      const all = [current.files, files].filter(Boolean).join("\n");
      if (all.split("\n").length > 10) throw new Error("一条消息最多添加 10 个文件");
      const value = packDraft(current.text, all, current.picks);
      drafts.save(key, value);
      if (!inReply && key === agentId()) draft.set(value); else if (reply()?.id === key) replyDraft.set(value);
    } catch (e) {
      notice.set(String(e));
    } finally {
      const pending = importing().slice();
      pending.splice(pending.indexOf(key), 1);
      importing.set(pending);
    }
  }
  const retrying = signal<{ agent: string; id: string } | null>(null);
  const recoveryRequests = signal<string[]>([]);
  const failedProbe = signal<{ key: string; reason: string } | null>(null);
  const recoveryKey = computed(() => sessionRecoveryKey(agentId(), state()));
  // A previous assistant may still be finishing its handshake after navigation.
  const recovering = () => recoveryRequests().includes(recoveryKey());
  const probeError = () => {
    const failure = failedProbe();
    return failure?.key === recoveryKey() ? failure.reason : "";
  };
  const sessionError = computed(() => {
    const s = state();
    if (!s || s.mainStatus !== "error" || s.selectedAgentId !== agentId()) return "";
    if (sessionProblem(s.error).kind === "missing" && s.messages.some(m => m.status === "not_sent" && m.statusDetail === s.error)) return "";
    return s.error || t("执行失败", "Execution failed");
  });
  const writerConflict = () => state()?.settings.kernel === "codex" && sessionProblem(sessionError()).kind === "writer";
  const waitingKey = computed(() => writerConflict() && /^thread \S+ already has an active writer$/.test(sessionError())
    ? recoveryKey() : "");
  const pausedWaits = signal<Record<string, string>>({}), elapsed = signal(0);
  const pauseWriterWait = () => pausedWaits.set({ ...pausedWaits(), [agentId()]: recoveryKey() });
  const waitingForWriter = () => !!waitingKey() && pausedWaits()[agentId()] !== waitingKey();
  // Only clear a pause when its assistant leaves this failure. Retrying the
  // same message can produce an identical recovery key on the next attempt.
  effect(() => {
    const id = agentId(), paused = pausedWaits();
    if (!paused[id] || state()?.selectedAgentId !== id || paused[id] === waitingKey()) return;
    const next = { ...paused };
    delete next[id];
    pausedWaits.set(next);
  });
  effect(() => {
    const key = waitingKey();
    elapsed.set(0);
    if (!key || !waitingForWriter()) return;
    const tick = writerWait(Date.now());
    const timer = setInterval(() => {
      if (!mounted || key !== waitingKey() || !waitingForWriter()) return;
      const step = tick(Date.now(), recovering() || !!retrying() || sending() || !!connectionError());
      elapsed.set(step.seconds);
      if (step.probe) void recover(false, false, true);
    }, 1000);
    return () => clearInterval(timer);
  });
  async function recover(fresh: boolean, fork = false, automatic = false) {
    const s = state(), key = recoveryKey(), resolvedError = sessionError();
    if (!s || !resolvedError || connectionError() || recovering() || retrying() || sending() || ((fresh || fork) && !probeError())) return;
    recoveryRequests.set([...recoveryRequests(), key]);
    try {
      await Jelli.recoverSession(s.selectedAgentId, s.piSession, fresh, fork, automatic ? resolvedError : "");
      if (!mounted || key !== recoveryKey()) return;
      failedProbe.set(null);
      if (sameNotice(notice(), resolvedError)) notice.set("");
      await refresh();
    } catch (e) {
      if (!mounted || key !== recoveryKey()) return;
      if (automatic && sameNotice(String(e), resolvedError)) return;
      if (!sameNotice(String(e), resolvedError)) pauseWriterWait();
      failedProbe.set({ key, reason: String(e) });
    } finally {
      recoveryRequests.set(recoveryRequests().filter(request => request !== key));
    }
  }
  function RecoveryLayout(p: { label: string; detail: string; raw?: string; actions: JSX.Element; hideTooltip?: boolean }) {
    const narrow = () => Math.min(width(), chatColumn().width) < 560;
    return <View style={{ alignSelf: "center", width: "100%", maxWidth: width(), paddingHorizontal: 32,
      paddingVertical: 10, flexDirection: narrow() ? "column" : "row", alignItems: narrow() ? "stretch" : "center", gap: 8 }}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: 4 }} tooltip={p.hideTooltip || !p.raw ? undefined : <Tooltip placement="top" style={{ maxWidth: 360, padding: 8, borderRadius: 8, backgroundColor: c.text }}>
        <Text style={{ fontSize: 12, color: c.paper }}>{p.raw}</Text>
      </Tooltip>}>
        <Text style={{ fontSize: 14, fontWeight: "600", color: dark() ? "#ffad9d" : "#a7493e" }}>{p.label}</Text>
        <Text style={{ fontSize: 12, color: c.muted }}>{p.detail}</Text>
      </View>
      <View style={{ ...row, flexWrap: "wrap", justifyContent: "flex-end", gap: 4 }}>{p.actions}</View>
    </View>;
  }
  function SessionRecovery() {
    const problem = () => sessionProblem(probeError() || sessionError(), state()?.settings);
    const invalidKey = () => problem().kind === "apiKey";
    const engineOnly = () => ["pi", "claude"].includes(state()?.settings.kernel ?? "");
    const waitHint = () => t(
      `等待 Codex 释放写入权（${elapsed()} 秒）。关闭其他窗口中的会话后将自动重连，未发出的消息请手动重试。`,
      `Waiting for Codex (${elapsed()}s). Close the other chat to reconnect automatically. Retry unsent messages manually.`);
    const detail = () => {
      if (waitingForWriter()) return waitHint();
      if (probeError() && writerConflict()) {
        return problem().kind === "writer"
          ? t("分支会保留原对话进度，未发送的消息需手动重发。", "A branch keeps your progress. Resend unsent messages manually.")
          : problem().hint;
      }
      if (probeError() && !invalidKey())
        return t("新会话保留聊天记录，未发送的消息需手动重发。", "A new session keeps your history. Resend unsent messages manually.");
      if (engineOnly() && !invalidKey())
        return problem().hint + t(" 重连仅检查引擎，发送时尝试恢复原会话。", " Reconnect checks the engine only. The next send tries to resume.");
      return problem().hint;
    };
    return <RecoveryLayout
      raw={probeError() || sessionError()} hideTooltip={invalidKey()}
      label={probeError() && problem().kind === "writer" ? t("原会话仍被占用", "Session is still in use") : problem().label}
      detail={detail()}
      actions={<>
        <If when={invalidKey()}>
          <Action target="engine" id="switch-engine" label={t("切换引擎", "Switch engine")} onPress={() => engineOpen.set(true)} />
        </If>
        <If when={!invalidKey()}>
          <If when={waitingForWriter()}>
            <Action id="cancel-writer-wait" label={t("取消等待", "Stop waiting")} onPress={pauseWriterWait} />
          </If>
          <Action target="reconnect" id={reconnectId("session", !!connectionError())} label={recovering() ? t("正在连接…", "Connecting…") : waitingForWriter() ? t("立即重试", "Retry now") : t("重新连接", "Reconnect")} disabled={!!connectionError() || recovering() || !!retrying() || sending()} onPress={() => { void recover(false); }} />
          <If when={probeError() && writerConflict()}>
            <Action target="reconnect" id="fork-session" primary label={t("在分支中继续", "Continue in a branch")} disabled={!!connectionError() || recovering() || !!retrying() || sending()} onPress={() => { void recover(false, true); }} />
          </If>
          <If when={probeError() && !writerConflict()}><Action target="reconnect" id="fresh-session" primary label={t("新建会话继续", "Continue in new session")} disabled={!!connectionError() || recovering() || !!retrying() || sending()} onPress={() => { void recover(true); }} /></If>
        </If>
      </>} />;
  }
  const otherError = computed(() => {
    const snapshot = state();
    const error = snapshot?.error;
    if (!error || snapshot.mainStatus === "error" || snapshot.messages.some(m => m.role === "user" && m.status === "not_sent" && m.statusDetail === error)) return "";
    return error;
  });
  const operationError = computed(() => {
    const message = notice();
    if (!message || sameNotice(message, sessionError()) || sameNotice(message, otherError()) ||
      state()?.messages.some(m => m.role === "user" && m.status === "not_sent" && sameNotice(message, m.statusDetail))) return "";
    return message;
  });
  const reconnecting = signal(false), reconnectError = signal("");
  async function reconnect(kind: "backend" | "agent", clearNotice = "") {
    if (reconnecting()) return;
    reconnecting.set(true); reconnectError.set("");
    try {
      if (kind === "backend") await Jelli.start();
      else await Jelli.reconnect(agentId());
      if (clearNotice && notice() === clearNotice) notice.set("");
      await refresh();
    } catch (e) { reconnectError.set(String(e)); }
    finally { reconnecting.set(false); }
  }
  function ChatRecovery() {
    const writer = () => sessionProblem(operationError()).kind === "writer";
    return <>
      <If when={connectionError()}><RecoveryLayout label={t("无法连接后台", "Unable to connect")}
        detail={t("请检查后台连接后重试。", "Check the background connection and retry.")} raw={connectionError()}
        actions={<Action target="reconnect" id={reconnectId("backend", true)} label={t("重新连接", "Reconnect")} disabled={reconnecting()} onPress={() => { void reconnect("backend"); }} />} /></If>
      <If when={sessionError()}><SessionRecovery /></If>
      <If when={operationError()}><RecoveryLayout
        label={writer() ? sessionProblem(operationError()).label : t("操作未完成", "Action not completed")}
        detail={writer() ? sessionProblem(operationError()).hint : localizeError(operationError())} raw={operationError()}
        actions={<>
          <If when={writer() && !sessionError() && state()?.mainStatus === "idle"}><Action target="reconnect" label={t("重新连接", "Reconnect")} disabled={!!connectionError() || reconnecting()} onPress={() => { void reconnect("agent", operationError()); }} /></If>
          <Action label={t("关闭", "Dismiss")} onPress={() => notice.set("")} />
        </>} /></If>
      <If when={reconnectError()}><RecoveryLayout label={t("重新连接失败", "Reconnect failed")}
        detail={localizeError(reconnectError())} raw={reconnectError()}
        actions={<Action label={t("关闭", "Dismiss")} onPress={() => reconnectError.set("")} />} /></If>
      <If when={otherError()}><RecoveryLayout
        label={sessionProblem(otherError()).kind === "writer" ? sessionProblem(otherError()).label : t("操作未完成", "Action not completed")}
        detail={sessionProblem(otherError()).kind === "writer" ? sessionProblem(otherError()).hint : localizeError(otherError())} raw={otherError()}
        actions={<If when={sessionProblem(otherError()).kind === "writer" && state()?.mainStatus === "idle"}>
          <Action target="reconnect" label={t("重新连接", "Reconnect")} disabled={!!connectionError() || reconnecting()} onPress={() => { void reconnect("agent"); }} />
        </If>} /></If>
      <If when={state()?.mainStatus === "stopping"}><RecoveryLayout label={t("正在停止回复", "Stopping reply")}
        detail={t("无响应时可强制重连，未确认的输入不会重发。", "Force reconnect if needed. Unconfirmed input will not be resent.")}
        actions={<Action target="reconnect" id={reconnectId("stopping", !!connectionError())} label={t("强制重连", "Force reconnect")} disabled={!!connectionError() || reconnecting()} onPress={() => { void reconnect("agent"); }} />} /></If>
    </>;
  }
  const canResend = (m: Message) => m.role === "user" && ["failed", "error", "interrupted"].includes(m.status)
    && !m.id.startsWith("ui-event-") && (Boolean(m.text) || m.content?.some(group => group.kind === "files"));
  const retryDisabled = () => Boolean(retrying() || connectionError() || recovering()) || permissionPending() || busy() || sending();
  async function resendHistory(aid: string, message: Message) {
    const paths = (message.content ?? []).flatMap(group => parseFiles(group.data).map(file => file.path));
    const files = paths.map(path => "- `" + path + "`").join("\n");
    if (files) {
      const available = parseFiles(await Jelli.attachmentPreview(files));
      if (available.length !== paths.length || available.some((file, i) => file.missing || file.path !== paths[i]))
        throw new Error(t("原附件不可用，请重新添加后发送", "Original attachment unavailable. Attach it again to send."));
    }
    await appSettings.modeReady;
    await Jelli.send(aid, Jelli.newId(), [message.text, files].filter(Boolean).join("\n\n"), message.replyTo, appSettings.sendMode());
    if (polling) await polling;
  }
  async function retryMessage(message: Message) {
    const resend = canResend(message);
    if ((!resend && !canContinueStopped(message) && !["not_sent", "paused"].includes(message.status)) || retryDisabled()) return;
    notice.set("");
    const aid = agentId();
    retrying.set({ agent: aid, id: message.id });
    // Keep fast local acknowledgements visible and absorb a second click.
    const feedback = new Promise<void>(resolve => setTimeout(resolve, 450));
    try {
      if (resend) await resendHistory(aid, message);
      else await Jelli.resumeGuidance(aid, message.id);
      await refresh();
      if (resend && aid === agentId()) {
        if (reply()) replyList?.scrollToEnd({ animated: !reduceMotion() });
        else list?.scrollToEnd({ animated: !reduceMotion() });
      }
    } catch (e) {
      if (aid === agentId()) notice.set(String(e));
    } finally {
      await feedback;
      retrying.set(null);
    }
  }
  function PausedResend(p: { message: () => Message }) {
    const label = () => t("重新发送", "Resend");
    return <Button testID={`resume-${p.message().id}`} accessibilityLabel={label()}
      disabled={retryDisabled()}
      tooltip={<ActionTip label={label()} placement="bottom" />}
      onPress={() => { void retryMessage(p.message()); }}
      style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: c.bubble }}
      hoverStyle={{ backgroundColor: c.card }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}>
      <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
        ctx.strokeStyle = c.muted;
        ctx.lineWidth = 1.5; ctx.lineCap = "round"; ctx.lineJoin = "round";
        ctx.stroke(new Path2D("M14 8a6 6 0 1 1-2.5-4.87 M9 1l3 2.3-2.5 2.6"));
      }} />
    </Button>;
  }
  // A target behind each row leaves links, selection and controls in front.
  function ThreadRow(p: { message: () => Message }) {
    return <View>
      <View testID={`reply-blank-${p.message().id}`} accessible={false} focusable={false} onPress={() => ui.press("reply", closeReply)}
        style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }} />
      <MessageRow message={p.message} thread />
    </View>;
  }
  function ThreadInset() {
    return <View accessible={false} focusable={false} onPress={() => ui.press("reply", closeReply)} style={{ height: threadFade }} />;
  }
  function MessageRow(p: { message: () => Message; thread?: boolean }) {
    let anchor: ViewRef | undefined;
    const hovered = signal(false);
    const user = () => p.message().role === "user";
    const narrowTable = () => !user() && chatColumn().width < 500 && /\n[ |:]*-{3,}.*\|/.test(p.message().text);
    const count = () => repliesByRoot().get(p.message().id)?.length ?? 0;
    const source = () => p.thread ? undefined : excerpts().get(p.message().id);
    const card = () => cards().get(p.message().id);
    const stackedCreation = () => chatColumn().width < 250;
    const createdAgent = () => creationLink(p.message(), state()?.agents ?? []);
    const cardStatus = () => taskStatus(card()?.approvals.length ? "approval" : card()?.task.status ?? "");
    const arriving = (Boolean(p.thread) || !p.message().replyTo) && arrivals.take(p.message().id);
    const kind = user()
      ? (welcome.departure()?.id === p.message().id ? "first" : "send")
      : (diving()?.id === p.message().id ? "dive" : "reply");
    const motion = createMessageMotion(kind, arriving, !!p.thread);
    const retryPending = () => retrying()?.agent === agentId() && retrying()?.id === p.message().id;
    const replyCount = () => t(`${count()} 条回复`, count() === 1 ? "1 reply" : `${count()} replies`);
    const retryOriginal = () => p.message().status === "not_sent" || (retryPending() && ["queued", "sending"].includes(p.message().status));
    const showStatus = () => (user() && retryOriginal()) || ["failed", "error", "unknown", "interrupted", "cancelled", "unconfirmed"].includes(p.message().status);
    function FailureControls() {
      return <If when={retryOriginal() || canResend(p.message())} else={<If when={canContinueStopped(p.message())} else={<MessageStatus message={p.message} />}>
        <StoppedResume message={p.message} disabled={retryDisabled()} resume={() => { void retryMessage(p.message()); }} />
      </If>}>
        <ResendButton id={`${retryOriginal() ? "retry" : "resend"}-${p.message().id}`} pending={retryPending()}
          reason={localizeError(p.message().statusDetail || status(p.message().status))}
          disabled={retryDisabled()} retry={() => { void retryMessage(p.message()); }} />
      </If>;
    }
    return <View testID={`message-${p.message().id}`} onLayout={motion.start} style={{ ...motion.style, pointerEvents: p.thread ? "box-none" : "auto", width: "100%", maxWidth: width(), alignSelf: "center", backgroundColor: !taskRecord() && highlightedMessage() === p.message().id ? c.card : "transparent", paddingHorizontal: narrowTable() ? 8 : 20, paddingVertical: 7, alignItems: user() ? "flex-end" : "flex-start" }}>
      <If when={source()}><View style={{ alignSelf: source()?.role === "user" ? "flex-end" : "flex-start", maxWidth: "88%" }}>
        <Button ref={ref => { anchor = ref; }} testID={`quote-${p.message().id}`} accessibilityLabel={t("查看引用对话", "View thread")} onPress={() => ui.press("reply", () => { void quote(p.message(), anchor); })}
          style={{ borderWidth: 1, borderColor: c.line, borderRadius: 15, paddingHorizontal: 12, paddingVertical: 5 }} focusVisibleStyle={{ borderColor: c.accent }}>
          <Text style={{ fontSize: 13, lineHeight: 17, color: c.muted, numberOfLines: 2 }}>{source()?.text}</Text>
        </Button>
        <View style={{ alignSelf: source()?.role === "user" ? "flex-end" : "flex-start", width: 18, height: 11, marginHorizontal: 12, borderBottomWidth: 2, borderColor: c.line,
          ...(source()?.role === "user" ? { borderRightWidth: 2, borderBottomRightRadius: 10 } : { borderLeftWidth: 2, borderBottomLeftRadius: 10 }) }} />
      </View></If>
      <If when={!p.message().text && user() && p.message().status === "paused"}><PausedResend message={p.message} /></If>
      <If when={!p.message().text && user() && showStatus()}><FailureControls /></If>
      <If when={p.message().text}><View onMouseEnter={() => hovered.set(true)} onMouseLeave={() => hovered.set(false)} style={{ ...row, pointerEvents: p.thread ? "box-none" : "auto", width: "100%", flexWrap: narrowTable() ? "wrap" : "nowrap", justifyContent: user() ? "flex-end" : "flex-start", gap: 8 }}>
      <If when={user() && p.message().status === "paused"}><PausedResend message={p.message} /></If>
      <If when={user() && showStatus()}><FailureControls /></If>
      <View ref={ref => { if (!source()) anchor = ref; }} style={{ ...bubbleStyle(user()), ...(narrowTable() ? { maxWidth: "100%", paddingHorizontal: 10 } : {}) }}>
        <BubbleBody openLocalLink={Jelli.openLocalLink} user={user()} text={p.message().text} streaming={p.message().status === "streaming"} size={appSettings.fontSize()} />
      </View>
      <If when={!user() && showStatus()}><MessageStatus message={p.message} /></If>
      <If when={!p.thread && !user()}><Button testID={`reply-${p.message().id}`} accessibilityLabel={t("引用回复", "Reply in thread")} onPress={() => ui.press("reply", () => { void quote(p.message(), anchor); })}
        style={{ width: 28, height: 28, justifyContent: "center", alignItems: "center", borderRadius: 14, opacity: hovered() ? 1 : 0 }}
        focusVisibleStyle={{ opacity: 1, backgroundColor: c.bubble, borderWidth: 1, borderColor: c.accent }} hoverStyle={{ opacity: 1, backgroundColor: c.bubble }}>
        <Canvas style={{ width: 16, height: 16 }} draw={ctx => { ctx.strokeStyle = c.text; ctx.lineWidth = 1.4; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.beginPath(); ctx.moveTo(13, 3); ctx.lineTo(13, 7); ctx.quadraticCurveTo(13, 9, 11, 9); ctx.lineTo(3, 9); ctx.moveTo(6, 6); ctx.lineTo(3, 9); ctx.lineTo(6, 12); ctx.stroke(); }} />
      </Button></If>
      </View></If>
      <Each of={p.message().content ?? []}>{content => <If when={content().kind === "ui"} else={<Media outgoing={user()} caption={Boolean(p.message().text)} client={Jelli} content={content()} />}><GenUI client={Jelli} content={content} /></If>}</Each>
      <If when={!p.message().text && !user() && !p.thread && p.message().content?.length}>
        <Action target="reply" id={`reply-${p.message().id}`} label={t("引用回复", "Reply in thread")} icon="↩" onPress={() => { void quote(p.message(), anchor); }} />
      </If>
      <If when={card()} else={<If when={createdAgent()} else={<View style={row}>
        <If when={p.message().relatedAgentId}><Action target="agent" label={agentName(p.message().relatedAgentId) ?? t("打开 Agent", "Open agent")} onPress={() => openAgent(p.message().relatedAgentId)} /></If>
      </View>}>{created => <Button testID={`created-agent-${p.message().id}`} accessibilityLabel={t(`打开${created().name}的对话`, `Open ${created().name}'s conversation`)}
        onPress={() => ui.press("agent", () => openAgent(created().id))}
        style={{ flexDirection: stackedCreation() ? "column" : "row", alignItems: "center", alignSelf: "flex-start",
          width: 320, maxWidth: "100%", borderRadius: 18, borderWidth: 1, borderColor: c.line, backgroundColor: c.card,
          gap: stackedCreation() ? 8 : 13, paddingHorizontal: stackedCreation() ? 10 : 16, paddingVertical: 14 }}
        hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderColor: c.accent, borderWidth: 2 }}>
        <View style={{ width: 58, height: 58, borderRadius: 29, alignItems: "center", justifyContent: "center",
          backgroundColor: agentTint(created().id).slice(0, 7) + (dark() ? "38" : "24") }}>
          <Avatar id={`created-avatar-${p.message().id}`} name={created().name} photo={agentPhoto(created().id)}
            mascot={agentMascot(created().id)} tint={agentTint(created().id)} size={43} state="idle" static />
        </View>
        <View style={{ flex: stackedCreation() ? undefined : 1, maxWidth: "100%", minWidth: 0, gap: 5,
          alignItems: stackedCreation() ? "center" : "flex-start" }}>
          <Text style={{ maxWidth: "100%", textAlign: stackedCreation() ? "center" : "left", color: c.text,
            fontSize: appSettings.fontSize(), fontWeight: "600", numberOfLines: stackedCreation() ? 2 : 1 }}>{created().name}</Text>
          <Text style={{ fontSize: 13, color: c.muted }}>{t("打开对话", "Open chat")}</Text>
        </View>
        <If when={!stackedCreation()}><Text style={{ color: c.text, fontSize: 19 }}>↗</Text></If>
      </Button>}</If>}>{current =>
        <View style={{ alignSelf: "flex-start", alignItems: "flex-start", width: "100%", marginTop: p.message().text ? 12 : 0, gap: 6 }}>
          <Button testID={`task-card-${current().task.id}`} accessibilityLabel={t(`查看事项 · ${current().task.title}`, `View task · ${current().task.title}`)}
            onPress={() => { void openTaskDetail(current().task.id, p.message().id); }}
            hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderColor: c.accent }}
            style={{ ...row, maxWidth: "100%", gap: 7, paddingHorizontal: 14, minHeight: 40, paddingVertical: 8,
              borderRadius: 20, borderWidth: 1, borderColor: taskRecord()?.id === current().task.id ? (dark() ? "#456482" : "#cce6f8") : c.line,
              backgroundColor: taskRecord()?.id === current().task.id ? (dark() ? "#21364a" : "#edf6fc") : c.card }}>
            <Text style={{ maxWidth: "30%", fontSize: appSettings.fontSize(), color: c.text, fontWeight: "500", numberOfLines: 1 }}>{identity(current().task.assigneeId).name}</Text>
            <Text style={{ fontSize: appSettings.fontSize(), color: c.muted }}>·</Text>
            <View style={{ flexShrink: 1, minWidth: 0 }}>
              <Text style={{ fontSize: appSettings.fontSize(), color: c.text, numberOfLines: 1 }}>{current().task.title}</Text>
            </View>
            <Text style={{ fontSize: 13, color: c.muted, numberOfLines: 1 }}>{cardStatus()}</Text>
          </Button>
          <If when={current().files.length > 0}>
            <Files taskAttachment client={Jelli} files={current().files} />
          </If>
        </View>
      }</If>
      <If when={!p.thread && count() > 0}><View style={{ ...row, gap: 6, marginTop: 5, paddingHorizontal: 4 }}>
        <Button testID={`thread-${p.message().id}`} accessibilityLabel={replyCount()} onPress={() => ui.press("reply", () => { void quote(p.message(), anchor); })}
          style={{ minHeight: 28, minWidth: 28, paddingHorizontal: 6, justifyContent: "center", alignItems: "center", borderRadius: 8 }}
          focusVisibleStyle={{ backgroundColor: c.bubble, borderWidth: 1, borderColor: c.accent }} hoverStyle={{ backgroundColor: c.bubble }}>
          <Text style={{ fontSize: 12, color: c.accent }}>{replyCount()}</Text>
        </Button>
      </View></If>
    </View>;
  }
  const welcome = createWelcome({
    owner: agentId,
    sending,
    empty: () => state()?.setup === "ready" && !messages().length && !state()?.history?.start &&
      !reply() && !exchange() && !channel.active() && panel() !== "profile" &&
      !approvals().first && !runningTasks().length && state()?.mainStatus !== "stopping" &&
      !sessionError() && !connectionError() && !operationError() && !otherError() && !reconnectError(),
    height: () => viewport().height,
    transcriptTop,
    width: () => chatColumn().width,
    hintWidth: welcomeHintWidth,
    prompt: () => !draft() && !sending() && !composing() && !state()?.settings.duty.trim() && !appearance(agentId())?.duty.trim(),
  });
  // The composer moves down on first send. A fast reply before it lands
  // uses the normal arrival, since there is no waiting avatar to dive.
  const visibleWait = computed(() => {
    const input = waiting();
    if (!input || (!reply() && (welcome.centered() || welcome.departure()))) return;
    if (reply() && reply()?.id !== input.replyTo) return;
    // A pending RPC has no row yet. Reserve space only with its committed row.
    if (!reply() && input === pendingSend()) return;
    return input;
  });
  // Keep the viewport fixed. Only the scrollable tail clears the swimmer at rest.
  function waitInset(inReply: boolean) {
    const input = visibleWait();
    if (!input || diving() || Boolean(reply()) !== inReply) return 0;
    if (!inReply && sharesWaitRow(input, messages().at(-1), Math.min(width(), chatColumn().width))) return 0;
    return Math.max(54, replyHeight());
  }
  function ReplyIndicator(p: { inReply?: boolean }) {
    const visible = () => p.inReply ? reply()?.id === (visibleWait() ?? diving())?.replyTo : !reply() && !readingHistory();
    // One value drives both directions so a fast reply can reverse entry in place.
    const progress = createAnimatedValue(1);
    const showing = computed(() => visible() && !!visibleWait() && !diving());
    effect(() => {
      const waiting = showing();
      if (reduceMotion() || (!waiting && !diving())) progress.set(waiting ? 0 : 1);
      else progress.timing(waiting ? 0 : 1, {
        delay: waiting && !p.inReply ? 120 : 0, duration: waiting ? 140 : diveDuration, easing: Easing.out(Easing.cubic),
      });
    });
    return <If when={visible() && (visibleWait() || (diving() && !reduceMotion()))}>
      <View testID={diving() ? "waiting-dive" : "waiting-input"} style={{ height: 0, width: "100%", maxWidth: width(), alignSelf: "center", pointerEvents: "none" }}>
        <View style={{ position: "absolute", bottom: p.inReply ? threadDismissHeight : 0, left: 0, right: 0, height: waitInset(!!p.inReply),
          backgroundColor: c.paper, maskImage: "linear-gradient(transparent, #ffffff88 60%, white)" }} />
        <View style={{ position: "absolute", bottom: p.inReply ? -8 : 8, left: 16,
          opacity: progress.interpolate({ inputRange: [0, .25, .75, 1], outputRange: [1, .84, .16, 0] }),
          transform: [{ translateY: progress.interpolate({ inputRange: [0, .5, 1], outputRange: [0, 3, 8] }) },
            { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, .92] }) }] }}>
          <WaitingAvatar mascot={agentMascot(agentId())} tint={agentTint(agentId())} photo={agentPhoto(agentId())} name={agentName(agentId())} />
        </View>
      </View>
    </If>;
  }
  // The task strip sits outside the scroll viewport. Fade only the transcript,
  // leaving its final message clear at rest and never stacking two fades.
  function taskInset(inReply: boolean) {
    return runningTasks().length && Boolean(reply()) === inReply && panel() !== "profile" &&
      !taskRecord() && !waitInset(inReply) ? 48 : 0;
  }
  function TaskFade(p: { inReply?: boolean }) {
    return <If when={taskInset(!!p.inReply)}>
      <View style={{ height: 0, width: "100%", maxWidth: width(), alignSelf: "center", pointerEvents: "none" }}>
        <View style={{ position: "absolute", bottom: p.inReply ? threadDismissHeight : 0, left: 0, right: 0,
          height: taskInset(!!p.inReply), backgroundColor: c.paper, maskImage: "linear-gradient(transparent, #ffffff88 60%, white)" }} />
      </View>
    </If>;
  }
  function RunningTasks(p: { animateResize: () => void }) {
    const count = computed(() => runningTasks().length);
    const position = signal(0);
    effect(() => {
      // Give the first task a full interval after changing assistants or task counts.
      agentId();
      const total = count();
      if (total) position.set(0);
      if (total < 2 || hidden()) return;
      const timer = setInterval(() => position.set((position() + 1) % total), 4000);
      cleanup(() => clearInterval(timer));
    });
    // Keep the last row only through its exit, never across assistants.
    const active = computed(() => count() ? runningTasks() : null);
    const shown = signal<State["tasks"]>([]);
    const opacity = createAnimatedValue(1);
    let owner = "";
    effect(() => {
      const id = agentId(), tasks = active();
      if (tasks || owner !== id || reduceMotion() || hidden() || connectionError()) {
        owner = id;
        opacity.set(1);
        shown.set(tasks ?? []);
        return;
      }
      if (!shown().length) return;
      opacity.timing(0, { duration: 100, easing: Easing.out(Easing.cubic) }).then(({ finished }) => {
        if (finished && !runningTasks().length) shown.set([]);
      });
    });
    const visible = computed(() => shown().length > 0);
    effect(() => { visible(); p.animateResize(); });
    return <If when={visible()}><View testID="running-tasks" style={{ ...row, opacity, paddingHorizontal: 12, paddingBottom: 4 }}>
      <Each of={shown().slice(position(), position() + 1)} key={task => task.id}>{task => {
        const fade = createAnimatedValue(reduceMotion() ? 1 : 0);
        if (!reduceMotion()) fade.timing(1, { duration: 160, easing: Easing.out(Easing.cubic) });
        return <View testID={`task-row-${task().id}`} style={{ ...row, opacity: fade, flex: 1, minWidth: 0, minHeight: 28, gap: 6 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3,
            backgroundColor: task().status === "running" ? dark() ? "#62c8ae" : "#22866e" : c.muted }} />
          <Text style={{ flexShrink: 1, minWidth: 0, fontSize: 13, color: c.muted, numberOfLines: 1 }}>{task().title}</Text>
          <Text style={{ fontSize: 12, color: c.muted, flexShrink: 0 }}>{task().status === "running" ? "…" : taskStatus(task().status)}</Text>
        </View>;
      }}</Each>
      <If when={shown().length > 1}>
        <Text style={{ fontSize: 12, color: c.muted, flexShrink: 0, paddingHorizontal: 8 }}>{`${position() + 1} / ${shown().length}`}</Text>
      </If>
    </View></If>;
  }

  function Composer(p: { inReply?: boolean }) {
    let composer: ViewRef | undefined;
    function animateResize() {
      if (!reduceMotion()) composer?.animateLayout({ type: "bezier", bezier: [0.2, 0, 0, 1], duration: 180 });
    }
    const height = signal(22);
    function resize(contentHeight: number) {
      const next = Math.max(22, Math.min(132, contentHeight));
      if (next === height()) return;
      animateResize();
      height.set(next);
    }
    const menuFor = signal("");
    const toggleId = p.inReply ? "reply-permission" : "permission";
    const open = () => Boolean(agentId()) && menuFor() === agentId();
    const activeMode = () => state()?.effectivePermissionMode || state()?.permissionMode;
    const showPermissionNote = () => busy() || activeMode() !== state()?.permissionMode || Boolean(state()?.permissionDetail);
    const permissionColor = () => activeMode() === "full" ? (dark() ? "#ffad66" : "#af5316") : open() ? c.accent : c.text;
    const selectedTint = () => c.selected;
    async function selectPermission(mode: ReturnType<typeof permissionChoices>[number]["mode"]) {
      if (permissionPending()) return;
      const id = agentId();
      savingPermission.set(true);
      try {
        await act(async () => {
          await Jelli.setPermission(id, mode);
          menuFor.set("");
        });
      } finally { savingPermission.set(false); }
    }
    const current = computed(() => unpackDraft(p.inReply ? replyDraft() : draft()));
    const hasDraft = () => Boolean(current().text.trim() || current().files);
    const availability = computed(() => permissionPending() ? (windowRefresh.pending() ? "refresh" : "permission")
      : sending() || recovering() ? "sending" : importing().includes(p.inReply ? reply()?.id ?? "" : agentId()) ? "loading"
      : hasDraft() ? "ready" : "empty");
    effect(() => ui.record(p.inReply ? "replyAvailability" : "availability", availability()));
    const options = () => Boolean(reply()) === Boolean(p.inReply) ? slashMatches() : [];
    // Keep the centered editor anchored while results change. The picker
    // occupies the welcome avatar's space instead of enlarging the footer.
    const overWelcome = () => !p.inReply && welcome.centered();
    const menuHeight = () => Math.min(192, 32 * options().length,
      overWelcome() ? Math.max(32, viewport().height - welcome.gap() - welcome.footer() - transcriptTop() - 16) : 192);
    const cursor = signal(0);
    let skillScroll: ScrollRef | undefined;
    const selection = () => options()[cursor()] ?? options()[0];
    const pickerKeys = new RichEditorPlugin("skillPicker").captureKeys(["ArrowUp", "ArrowDown", "Escape"], key => {
      if (key === "Escape") { slashOwner.set(""); return; }
      const count = options().length;
      if (!count) return;
      const index = (options().indexOf(selection()) + (key === "ArrowDown" ? 1 : -1) + count) % count;
      cursor.set(index); skillScroll?.scrollTo({ y: Math.max(0, index - 2) * 32, animated: false });
    });
    effect(() => { pickerKeys.capturing = !composing() && (options().length > 0 || (Boolean(reply()) === Boolean(p.inReply) && skillsLoading())); });
    const rich = signal<RichEditorSession | null>(null);
    let richOwner = "", richText = "", generation = 0;
    // Publish the editor's text before edit() triggers draft synchronization.
    function saveEditor(editor: RichEditorSession) {
      const { text, picks } = skillDraft(editor.doc);
      richText = text;
      edit(text, p.inReply, current().files, picks);
      return text;
    }
    const owner = () => p.inReply ? reply()?.id ?? "" : agentId();
    effect(() => {
      const editor = rich();
      const saved = current(), key = owner();
      if (editor && richOwner === key && richText === saved.text) return;
      const doc = saved.picks?.length && restoredDoc(saved.text, saved.picks);
      richOwner = key;
      richText = saved.text;
      generation++;
      rich.set(skillEditor(doc || saved.text, submit, c, pickerKeys));
    });
    function choose(skill: AgentSkill) {
      if (!options().includes(skill)) return;
      slashOwner.set("");
      const editor = rich();
      if (!editor || !pickSkill(editor, slashEnd(), skill)) return;
      saveEditor(editor);
      editor.focus();
    }
    function submit() {
      if (composing() || skillsLoading()) return;
      const skill = selection();
      if (skill) choose(skill); else void send(p.inReply);
    }
    const stopping = () => state()?.mainStatus === "stopping";
    return <View ref={ref => { composer = ref; }}
      onLayout={e => { if (!p.inReply) welcome.footer.set(e.bounds.size.height); }}
      style={{ marginBottom: p.inReply ? 0 : welcome.gap(), transform: p.inReply ? undefined : [{ translateY: welcome.descent }],
        width: "100%", maxWidth: width(), alignSelf: "center", paddingHorizontal: 20, paddingBottom: 18, paddingTop: 8 }}>
      <If when={state()?.setup === "ready" && panel() !== "profile" && Boolean(p.inReply) === Boolean(reply())}>
        <RunningTasks animateResize={animateResize} />
      </If>
      <If when={options().length > 0}><View testID="slash-menu" style={{ marginTop: overWelcome() ? -menuHeight() - 16 : 0, padding: 5, marginBottom: 4, borderWidth: 1, borderColor: c.line, borderRadius: 14, backgroundColor: c.card }}>
        <Scroll ref={ref => { skillScroll = ref; }} style={{ height: menuHeight(), marginRight: -5 }} contentStyle={{ paddingRight: 8 }}>
          <Each of={options()} key={skill => skill.reference}>{(skill, index) => {
            const active = () => selection() === skill();
            return <Button testID={`slash-${skill().name}`} selected={active()} onPress={() => choose(skill())}
              accessibilityLabel={skill().description ? `${skill().name} · ${skill().description}` : skill().name}
              onMouseEnter={() => cursor.set(index())} onMouseMove={() => cursor.set(index())}
              style={{ ...row, gap: 8, paddingHorizontal: 10, height: 32, borderRadius: 8, backgroundColor: active() ? c.selected : "transparent" }}>
              <Canvas style={{ width: 14, height: 14 }} draw={ctx => {
                ctx.strokeStyle = active() ? c.text : c.muted; ctx.lineWidth = 1.25; ctx.lineJoin = "round"; ctx.stroke(skillCube);
              }} />
              <View style={{ ...row, flex: 1, minWidth: 0, gap: 10 }}>
                <Text style={{ maxWidth: skill().description ? "65%" : "100%", fontWeight: "600", color: c.text, fontSize: 14, numberOfLines: 1 }}>{skill().name}</Text>
                <If when={Boolean(skill().description)}><Text style={{ flex: 1, color: c.muted, fontSize: 12, numberOfLines: 1 }}>{skill().description}</Text></If>
              </View>
            </Button>;
          }}</Each>
        </Scroll>
      </View></If>
      <View style={{ padding: 7, borderWidth: 1, borderColor: c.line, borderRadius: 27, backgroundColor: c.card }}>
        <AttachmentPreview client={Jelli} text={current().files} beforeExpand={() => {
          // Preserve the bottom anchor only for readers already following new messages.
          const target = p.inReply ? (followThreadEnd ? replyList : undefined)
            : positions.has(agentId()) ? undefined : list;
          return () => {
            if (target) setTimeout(() => {
              if (target === (p.inReply ? replyList : list)) target.scrollToEnd({ animated: !reduceMotion() });
            }, reduceMotion() ? 0 : 180);
          };
        }} onRemove={path => {
          const { text, files } = current();
          edit(text, p.inReply, files.split("\n").filter(line => line !== "- `" + path + "`").join("\n"), current().picks);
        }} />
        <View style={{ ...row, gap: 4, alignItems: "flex-end" }}>
          <Action target="attach" label={t("添加文件", "Attach files")} icon="＋" onPress={() => { void attach(Boolean(p.inReply), () => Jelli.attachFiles()); }} />
          <Each of={rich() ? [rich()!] : []} key={() => generation}>{session => <RichEditor editor={session()} ref={ref => { if (p.inReply) replyInput = ref; else mainInput = ref; }} autoFocus testID={p.inReply ? "reply-input" : "composer"}
              accessibilityLabel={p.inReply ? t("引用回复内容", "Thread reply") : t(`给${state()?.settings.name ?? ""}发消息`, `Message ${state()?.settings.name ?? ""}`)}
              placeholder={p.inReply ? t("回复这条消息…", "Reply to this message…") : t("发消息…", "Message…")}
              onSelectionChange={({ selection: caret }) => { const editor = session();
                if (!caret.empty) editor.dispatch({ steps: [], meta: { "closeHistory$": true } });
                if (slashOwner() && slashOwner() === commandOwner(p.inReply) && (!caret.empty || textOffset(editor.doc, caret.head) !== slashEnd())) slashOwner.set(""); }}
              onChange={() => { const editor = session(); if (editor !== rich() || richOwner !== owner()) return;
                const before = richText, next = saveEditor(editor);
                const end = editEnd(before, next);
                cursor.set(0); slashEnd.set(end);
                slashOwner.set(skillQuery(next, end) !== undefined ? commandOwner(p.inReply) ?? "" : ""); }}
              onCompositionChange={e => composing.set(e.composing)} onContentSizeChange={e => resize(e.contentSize.height)}
              pasteMaxSize={20 * 1024 * 1024} onPasteFiles={({ paste }) => { void attach(Boolean(p.inReply), async () => {
                if (paste.tooLarge.length) throw new Error(t("请粘贴不超过 20 MB 的图片", "Paste images up to 20 MB each"));
                if (paste.files.length + paste.uris.length > 10) throw new Error(t("一次最多添加 10 个文件", "Attach up to 10 files at a time"));
                return Jelli.attachPastedFiles(paste.uris, paste.files.map(file => file.data)); }); }}
              styles={{ content: { paddingHorizontal: 4, paddingVertical: 5 }, nodes: { paragraph: { fontSize: appSettings.fontSize(), lineHeight: appSettings.fontSize() + 6, color: c.text } } }}
              style={{ flex: 1, height: Math.max(height(), appSettings.fontSize() + 6) + 10 }} />}</Each>
          <If when={state()?.setup === "ready"}>
            <Popover open={open()} onOpenChange={e => { if (e.open) slashOwner.set(""); menuFor.set(e.open ? agentId() : ""); }}
              placement="top" align="end" offset={8} margin={8}
              trigger={<Button testID={toggleId} accessibilityLabel={t(`对话权限，${permissionLabel(activeMode())}`, `Chat permissions, ${permissionLabel(activeMode())}`)}
                tooltip={<ActionTip label={permissionLabel(activeMode())} />}
                focusVisibleStyle={{ borderColor: c.accent, borderWidth: 1 }}
                hoverStyle={{ backgroundColor: selectedTint() }}
                style={{ ...row, gap: 4, height: 32, paddingHorizontal: 8, borderRadius: 16, backgroundColor: open() ? selectedTint() : "transparent" }}>
                <PermissionShield size={14} mode={activeMode()} color={permissionColor()} />
                <Text style={{ fontSize: 10, color: permissionColor() }}>▾</Text>
              </Button>}>
              <View style={{ width: showPermissionNote() ? 218 : 152, padding: 4, borderRadius: 11, borderWidth: 1, borderColor: c.line, backgroundColor: c.card }}>
                <Each of={permissionChoices().slice()}>{choice => {
                  const selected = () => state()?.permissionMode === choice().mode;
                  return <Button testID={`${toggleId}-${choice().mode}`} accessibilityLabel={choice().label}
                    selected={selected()} disabled={permissionPending()} onPress={() => ui.press("permission", () => { void selectPermission(choice().mode); })}
                    tooltip={<Tooltip placement="left" style={{ maxWidth: 200, padding: 7, borderRadius: 7, backgroundColor: c.text }}>
                      <Text style={{ color: c.paper, fontSize: 12 }}>{choice().detail}</Text>
                    </Tooltip>}
                    hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
                    style={{ ...row, height: 30, paddingHorizontal: 9, borderRadius: 7 }}>
                    <PermissionShield size={14} mode={choice().mode} color={c.text} />
                    <Text style={{ flex: 1, color: c.text, fontSize: 13 }}>{choice().label}</Text>
                    <If when={selected()}><Text style={{ color: c.text, fontSize: 13 }}>✓</Text></If>
                  </Button>;
                }}</Each>
                <If when={showPermissionNote()}>
                  <View style={{ borderTopWidth: 1, borderColor: c.line, padding: 7, gap: 4 }}>
                    <If when={busy()}><Text style={{ color: c.muted, fontSize: 12 }}>{t("更改从下一轮对话生效", "Changes apply next turn")}</Text></If>
                    <If when={activeMode() !== state()?.permissionMode}>
                      <Text style={{ color: c.text, fontSize: 12 }}>{t("已选", "Selected: ")}{permissionLabel(state()?.permissionMode)}{t("，实际使用", ", active: ")}{permissionLabel(activeMode())}</Text>
                    </If>
                    <If when={state()?.permissionDetail}><Text style={{ color: c.muted, fontSize: 12 }}>{localizeError(state()?.permissionDetail ?? "")}</Text></If>
                  </View>
                </If>
              </View>
            </Popover>
          </If>
          <Action target="send" id={p.inReply ? "reply-send" : "send"} label={t("发送消息", "Send message")} icon="↑" shortcut="send" primary disabled={availability() !== "ready"} onPress={submit} />
          <If when={busy()}>
            <Action target="stop" id={p.inReply ? "reply-stop" : "stop"} label={stopping() ? t("正在停止回复", "Stopping reply") : t("停止回复", "Stop reply")} icon="■" disabled={stopping()} onPress={() => { void act(() => Jelli.stop(agentId())); }} />
          </If>
        </View>
      </View>
    </View>;
  }
  const narrowTask = () => viewport().width < 640;
  function TaskFollowUp() {
    return <If when={taskDetail()}>{detail =>
      <View style={{ paddingHorizontal: 22, paddingBottom: 18, gap: 7 }}>
        <If when={!["unknown", "stopping"].includes(detail().task.status)}>
          <Text style={{ color: c.muted, fontSize: 12, paddingHorizontal: 8, numberOfLines: 1 }}>{t("追问", "Ask ")}{identity(detail().task.assigneeId).name} · {detail().task.title}</Text>
          <View style={{ ...row, padding: 5, paddingLeft: 16, borderRadius: 22, borderWidth: 1, borderColor: c.line, backgroundColor: c.card }}>
            <Input testID="task-followup-input" accessibilityLabel={t("追问内容", "Follow-up message")} value={taskDetailDraft()} onChange={e => taskDetailDraft.set(e.value)}
              placeholder={t("补充要求或追问…", "Ask a follow-up…")} onSubmit={() => { void followUpTask(); }}
              style={{ flex: 1, minHeight: 32, fontSize: 14, color: c.text }} />
            <Action primary id="task-followup-send" label={t(`发送给 ${identity(detail().task.assigneeId).name}`, `Send to ${identity(detail().task.assigneeId).name}`)} icon="↑"
              disabled={!taskDetailDraft().trim() || taskDetailBusy()} onPress={() => { void followUpTask(); }} />
          </View>
        </If>
        <If when={detail().task.status === "unknown"}><Text style={{ color: c.muted, fontSize: 12 }}>{t("请先核查此事项的执行结果，再继续。", "Review this task's result before continuing.")}</Text></If>
        <If when={taskDetailError()}><Text style={{ color: c.muted, fontSize: 12 }}>{taskDetailError()}</Text></If>
      </View>
    }</If>;
  }

  function TaskSidebar() {
    const heading = () => ({ fontSize: 14, lineHeight: 20, fontWeight: "600" as const, color: profile.text });
    const body = () => ({ fontSize: 14, lineHeight: 20, color: dark() ? c.muted : "#606165" });
    const section = () => ({ borderTopWidth: 1, borderColor: profile.line, paddingTop: 24, gap: 12 });
    const from = taskOrigin?.owner ?? agentId();
    return <View testID="task-detail" accessibilityLabel={t("事项记录", "Task record")}
      style={{ width: narrowTask() ? viewport().width : Math.min(340, viewport().width - 360),
        ...(narrowTask() ? { position: "absolute", top: 0, right: 0, bottom: 0 } : {}),
        backgroundColor: dark() ? c.sidebar : "#fbfbfb", borderLeftWidth: 1, borderColor: profile.line }}>
      <View style={{ ...row, paddingLeft: narrowTask() ? 78 : 4, height: 36 }}>
        <Action id="task-detail-close" label={t("返回", "Back")} icon="‹" shortcut="close" onPress={closeTaskDetail} />
      </View>
      <Scroll testID="task-detail-record" style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 16, paddingTop: 18, paddingBottom: 28, gap: 28 }}>
        <If when={taskDetail()} else={<Text style={body()}>{taskDetailError() || t("正在读取事项记录…", "Loading task record…")}</Text>}>{detail => {
          const task = () => detail().task;
          const history = () => detail().messages.filter(m => m.text.trim());
          const files = () => detail().messages.filter(m => m.content.some(content => content.kind === "files"));
          return <>
            <View style={{ gap: 7 }}>
              <Text style={heading()}>{task().title}</Text>
              <View testID="task-outcome">
                <AgentMarkdown openLocalLink={Jelli.openLocalLink} text={[taskStatus(task().status), taskSummary()?.outcome].filter(Boolean).join(" · ")} size={14} lineHeight={20} color={body().color} />
              </View>
              <If when={taskSummary()?.review}><AgentMarkdown openLocalLink={Jelli.openLocalLink} text={taskSummary()?.review ?? ""} size={14} lineHeight={20} color={body().color} /></If>
              <If when={taskSummary()?.fullText}>
                <Button testID="task-full-result" onPress={() => resultOpen.set(!resultOpen())} style={{ alignSelf: "flex-start", paddingVertical: 4 }}>
                  <Text style={{ fontSize: 13, color: c.muted }}>{resultOpen() ? t("收起全文", "Show less") : t("查看全文", "Show full result")}</Text>
                </Button>
                <If when={resultOpen()}><AgentMarkdown openLocalLink={Jelli.openLocalLink} text={taskSummary()?.fullText ?? ""} size={14} lineHeight={20} /></If>
              </If>
              <If when={linkError()}><Text style={body()}>{linkError()}</Text></If>
            </View>
            <If when={files().length}>
              <View style={section()}>
                <Text style={heading()}>{task().revision > 1 ? t("全部版本的附件", "Attachments from all revisions") : t("附件", "Attachments")}</Text>
                <Each of={files()} key={m => m.id}>{record =>
                  <Each of={record().content.filter(content => content.kind === "files")}>{content => <Media taskAttachment client={Jelli} content={content()} />}</Each>
                }</Each>
              </View>
            </If>
            <View style={section()}>
              <Button testID="task-request" onPress={() => requestOpen.set(!requestOpen())}
                accessibilityLabel={requestOpen() ? t("收起委派要求", "Hide assignment") : t("展开委派要求", "Show assignment")}
                hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
                style={{ ...row, minHeight: 28, borderRadius: 6 }}>
                <Text style={{ ...heading(), flex: 1 }}>{t("委派要求", "Assignment")}</Text>
                <Text style={{ color: c.muted, fontSize: 17 }}>{requestOpen() ? "⌄" : "›"}</Text>
              </Button>
              <If when={requestOpen()}><Text style={body()}>{task().goal}</Text></If>
            </View>
            <If when={task().trace || history().length}>
              <View style={section()}>
                <Button testID="task-history" onPress={() => historyOpen.set(!historyOpen())}
                  accessibilityLabel={historyOpen() ? t("收起历史记录", "Hide history") : t("展开历史记录", "Show history")}
                  hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
                  style={{ ...row, minHeight: 28, borderRadius: 6 }}>
                  <Text style={{ ...heading(), flex: 1 }}>{t("历史记录", "History")}</Text>
                  <Text style={{ color: c.muted, fontSize: 17 }}>{historyOpen() ? "⌄" : "›"}</Text>
                </Button>
                <If when={historyOpen()}>
                  <View testID="task-history-content" style={{ gap: 16 }}>
                    <If when={task().trace}>
                      <Text style={body()}>{task().trace.trim().replace(/^第 (\d+) 版要求（(\w+)）：/gm,
                        (_, version, state) => t(`第 ${version} 版（${taskStatus(state)}）`, `Revision ${version} (${taskStatus(state)}) · `))}</Text>
                    </If>
                    <Each of={history()} key={m => m.id}>{record =>
                      <View style={{ gap: 4 }}>
                        <Text style={{ fontSize: 12, color: c.muted }}>{record().role === "user" ? t("你", "You")
                          : identity(record().role === "agent" ? task().requesterId : task().assigneeId).name}</Text>
                        <If when={record().role === "user"} else={<AgentMarkdown openLocalLink={Jelli.openLocalLink} text={record().text} streaming={record().status === "streaming"} size={14} lineHeight={20} />}>
                          <View selectable><Text style={{ ...body(), color: c.text }}>{record().text}</Text></View>
                        </If>
                      </View>
                    }</Each>
                  </View>
                </If>
              </View>
            </If>
            <If when={task().assigneeId === from && canStopTask(task().status)}>
              <Action label={t("停止事项", "Stop task")} onPress={() => { void act(() => Jelli.stopTask(from, task().id)); }} />
            </If>
          </>;
        }}</If>
      </Scroll>
      <If when={narrowTask()}><TaskFollowUp /></If>
    </View>;
  }

  function ProfileContent(p: { current: State }) {
    const tab = signal<"routines" | "library">("routines");
    const query = signal("");
    const expanded = signal<string[]>([]);
    const tabs = () => [{ id: "routines", label: t("活动", "Activity") }, { id: "library", label: t("资料库", "Library") }] as const;
    const ownTasks = computed(() => tasks().filter(task => task.title.trim() && (task.assigneeId === agentId() || task.requesterId === agentId())));
    // A task is the daemon's background-session record; don't duplicate it as another list row.
    const ended = (task: State["tasks"][number]) => ["completed", "cancelled", "failed"].includes(task.status);
    const attention = (task: State["tasks"][number]) => ["approval", "review", "unknown"].includes(task.status) ||
      (state()?.attention ?? []).some(item => item.taskId === task.id && item.kind === "approval");
    function ActivityGroup(p: { done: boolean }) {
      const key = p.done ? "completed" : "ongoing";
      const items = () => ownTasks().filter(task => ended(task) === p.done);
      const more = () => expanded().includes(key);
      let laidOut = false;
      return <If when={items().length}>
        <View testID={`activity-${key}`} onLayout={() => { laidOut = true; }} style={{ gap: 4 }}>
          <Text style={{ fontSize: 14, fontWeight: "500", color: profile.muted, paddingHorizontal: 4, paddingVertical: 6 }}>{p.done ? t("已完成", "Completed") : t("进行中", "In progress")}</Text>
          <Each of={more() ? items() : items().slice(0, 8)} key={item => item.id}>{(item, index) => {
            const needs = () => attention(item()), done = () => ended(item());
            const color = () => needs() ? "#efac00" : done() ? profile.muted : c.line;
            let rowRef: ViewRef | undefined;
            let position = index();
            effect(() => {
              const next = index();
              if (next !== position && !reduceMotion())
                rowRef?.animateLayout({ type: "easeOut", duration: 210 });
              position = next;
            });
            const opacity = laidOut && !reduceMotion() ? createAnimatedValue(0) : undefined;
            let entered = false;
            return <View ref={ref => { rowRef = ref; }} style={{ backgroundColor: dark() ? c.paper : "#ffffff", opacity }} onLayout={() => {
              if (!opacity || entered) return;
              entered = true;
              if (reduceMotion()) opacity.set(1);
              else opacity.timing(1, { duration: 150, easing: Easing.out(Easing.cubic) });
            }}>
              <Button testID={`activity-task-${item().id}`} accessibilityLabel={item().title} disabled={sending()} onPress={() => { void openTaskDetail(item().id); }}
                hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
                style={{ ...row, gap: 12, paddingHorizontal: 8, paddingVertical: 10, borderRadius: 12 }}>
                <Canvas style={{ width: 15, height: 15 }} draw={ctx => {
                  ctx.strokeStyle = color(); ctx.fillStyle = color(); ctx.lineWidth = 1.25;
                  ctx.beginPath(); ctx.arc(7.5, 7.5, 6.25, 0, Math.PI * 2);
                  if (needs() || done()) {
                    ctx.fill(); ctx.strokeStyle = c.paper; ctx.lineCap = "round"; ctx.lineJoin = "round";
                    ctx.stroke(new Path2D(item().status === "completed" ? "M4.5 7.5l2 2 4-4" : "M4.7 7.5h5.6"));
                  } else ctx.stroke();
                }} />
                <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                  <Text style={{ fontSize: 15, fontWeight: "500", lineHeight: 20, color: profile.text, numberOfLines: 1 }}>{item().title}</Text>
                  <Text style={{ fontSize: 13, lineHeight: 18, color: profile.muted, numberOfLines: 1 }}>{[needs() ? t("需要关注", "Needs attention") : taskStatus(item().status), localizeError(item().error) || taskExcerpt(item().result) || item().goal].filter(Boolean).join(" · ")}</Text>
                </View>
              </Button>
            </View>;
          }}</Each>
          <If when={items().length > 8}>
            <Button onPress={() => expanded.set(more() ? expanded().filter(value => value !== key) : [...expanded(), key])}
              style={{ paddingLeft: 35, paddingVertical: 6 }}><Text style={{ fontSize: 13, color: profile.muted }}>{more() ? t("收起", "Show less") : t("查看更多", "Show more")}</Text></Button>
          </If>
        </View>
      </If>;
    }
    return <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 12, paddingBottom: 18, gap: 22 }}>
      <View style={{ ...row, justifyContent: "center", gap: 3 }}>
        <Each of={tabs()}>{item => {
          const active = () => tab() === item().id;
          return <Button testID={`profile-${item().id}`} accessibilityLabel={item().label} selected={active()}
            onPress={() => ui.press("tab", () => tab.set(item().id))} hoverStyle={{ backgroundColor: c.bubble }}
            focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
            style={{ paddingHorizontal: 12, height: 34, justifyContent: "center", borderRadius: 18,
              backgroundColor: active() ? c.selected : "transparent" }}>
            <Text style={{ fontSize: 14, fontWeight: active() ? "500" : "400", color: active() ? profile.text : profile.muted }}>{item().label}</Text>
          </Button>;
        }}</Each>
      </View>
      <If when={tab() === "routines"} else={
        <AgentLibrary client={Jelli} state={indexed() ?? p.current} query={query()} onQuery={value => query.set(value)} />
      }>
        <Scroll testID="profile-activity" style={{ flex: 1, marginRight: -12 }} contentStyle={{ paddingRight: 12, gap: 20, paddingBottom: 12 }}>
          <View style={{ gap: 5 }}>
            <Text style={{ fontSize: 14, fontWeight: "500", color: profile.muted, paddingHorizontal: 4 }}>{t("定时任务", "Schedules")}</Text>
            <RoutinesSection client={Jelli} viewport={viewport()} snapshot={state} refresh={refresh} />
          </View>
          <ActivityGroup done={false} />
          <ActivityGroup done />
        </Scroll>
      </If>
    </View>;
  }
  return <View onLayout={e => viewport.set(e.bounds.size)} style={{ flex: 1, backgroundColor: c.paper }}>
    <If when={state()} else={<View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}><Text style={{ color: c.muted }}>{localizeError(startupError() || connectionError()) || t("正在打开 Jelli…", "Opening Jelli…")}</Text><If when={startupError()}><Action label={t("重试启动", "Try again")} primary onPress={() => { void start(); }} /></If></View>}>
    <If when={state()?.setup === "new" || (state()?.setup === "migration" && migrating())} else={<>
    <View style={{ flex: 1, flexDirection: "row" }}>
    <If when={!taskRecord() && (layout().left > 0 || edges().left > 0)}>
    <View style={{ width: edges().left, overflow: "hidden", backgroundColor: rosterBackground(), borderRightWidth: 1, borderColor: c.line }}>
    <View testID="agent-roster" style={{ width: layout().left, flex: 1, opacity: .35 + .65 * edges().reveal, paddingTop: compact() ? titleBarHeight : 0, paddingBottom: shortRail() ? 4 : 14, backgroundColor: rosterBackground() }}>
      <If when={!compact()}><View style={{ height: titleBarHeight, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 10, marginBottom: 18, paddingHorizontal: 10 }}>
        <RosterTools />
      </View></If>
      <View style={{ flex: 1 }}>
        <Scroll testID="agent-roster-scroll" style={{ flex: 1 }} contentStyle={{ gap: compact() ? 6 : 5, paddingHorizontal: compact() ? 9 : 12, paddingBottom: rosterFade }}>
          <If when={primary()}>{agent => <View testID="main-agent-slot" style={{ alignItems: "center", marginBottom: compact() ? 0 : 8 }}>
            <AgentEntry agent={agent} primary />
          </View>}</If>
          <If when={!compact()}><ChannelEntry /></If>
          <Each of={others()} key={a => a.id}>{a => <>
            <If when={compact() && primary() && a().id === firstRegular()}>
              <View testID="roster-separator" style={{ marginHorizontal: 6, marginVertical: 3, height: 1, backgroundColor: c.line }} />
            </If>
            <AgentEntry agent={a} />
          </>}</Each>
        </Scroll>
        <View style={{ position: "absolute", bottom: 0, left: 0, right: 7, height: rosterFade, pointerEvents: "none",
          backgroundColor: rosterBackground(), maskImage: "linear-gradient(transparent, #ffffff20 25%, #ffffff85 50%, #ffffffe0 75%, white)" }} />
      </View>
      <View style={{ flexDirection: compact() ? "column" : "row", alignItems: "center", justifyContent: "space-between", gap: shortRail() ? 1 : 4, paddingHorizontal: 10, paddingTop: 4 }}>
        <If when={compact()}><RosterTools /><ChannelEntry /></If>
        <SidebarIcon kind="settings" label={t("设置", "Settings")} onPress={() => { appSettings.open(); ui.record("state", "settings"); }} />
        <SidebarIcon kind="github" label={t("打开 GitHub 仓库", "Open GitHub repository")} onPress={() => { void openUrl("https://github.com/Rosemary1812/Jelli").then(result => { if (!result.opened) { appSettings.fail(t("无法打开 GitHub，请检查默认浏览器", "Could not open GitHub. Check your default browser.")); appSettings.open(); } }).catch(() => { appSettings.fail(t("无法打开 GitHub，请检查默认浏览器", "Could not open GitHub. Check your default browser.")); appSettings.open(); }); }} />
      </View>
    </View></View></If>
    <If when={!channel.active()} else={<Channel openLocalLink={Jelli.openLocalLink} press={ui.press} channel={channel} width={width()} fontSize={appSettings.fontSize()} narrow={viewport().width < 640}
      name={agentName} photo={agentPhoto} mascot={agentMascot} tint={agentTint} participants={roster().map(a => a.id)}
      toggleRoster={() => rosterOpen.set(!rosterOpen())} composition={value => composing.set(value)} />}>
    <View onLayout={e => chatColumn.set({ x: e.bounds.origin.x, width: e.bounds.size.width })} style={{ flex: 1 }}>
    <If when={exchange()} else={<View style={{ flex: 1 }}>
    <View style={{ height: headerHeight }} />
    <If when={state()?.setup === "migration"}><View style={{ ...row, flexWrap: "wrap", paddingHorizontal: 20, paddingVertical: 12, backgroundColor: c.card }}>
      <Text style={{ flex: 1, fontSize: 14, color: c.text }}>{t("这位助手需要更换本地 Agent 才能继续工作。", "Choose a new local agent to continue.")}</Text>
      <Action target="engine" id="migrate-agent" label={t("选择新连接", "Change connection")} primary onPress={() => { panel.set("closed"); reply.set(null); migrating.set(true); }} />
    </View></If>
    <View onLayout={e => transcriptTop.set(e.bounds.origin.y)} style={{ flex: 1, opacity: reply() ? 0.13 : 1,
      transitionProperty: "opacity", transitionDuration: reduceMotion() ? 0 : 280 }}>
    <If when={messages().length > 0} else={<View style={{ flex: 1 }} />}>
      <Each of={[agentId()]} key={id => id}>{id => <Conversation owner={id()} />}</Each>
    </If>
    <TaskFade />
    <ReplyIndicator />
    <ApprovalQueue queue={approvals()} width={Math.max(0, Math.min(width(), chatColumn().width) - 40)} task={tasks().find(task => task.id === approvals().first?.taskId)?.title}
      disabled={Boolean(connectionError()) || Boolean(deciding())}
      decide={(id, choice) => ui.press("approval", () => { void decide(id, choice); })} />
    <If when={!reply() && state()?.setup === "ready"}><ChatRecovery /></If>
    <If when={taskRecord()} else={<If when={state()?.setup === "ready"}><Composer /></If>}>
      <If when={!narrowTask()}><TaskFollowUp /></If>
    </If>
    </View>
    <If when={reply()}><View style={{ position: "absolute", top: transcriptTop() - underlap(), bottom: 0, right: 0, left: 0, pointerEvents: "none",
      backdropFilter: "blur(12px)", maskImage: "linear-gradient(transparent, white 24px)" }} /></If>
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "box-none" }}>
      <View style={{ position: "absolute", top: 0, height: headerHeight, left: 0, right: 0, pointerEvents: "none",
        backgroundColor: c.paper, maskImage: "linear-gradient(white, #ffffff88 40%, transparent)" }} />
      <If when={taskRecord()}><View style={{ position: "absolute", top: 0, left: 0, right: 0, height: titleBarHeight, justifyContent: "center", alignItems: "center", pointerEvents: "none" }}>
        <Text style={{ fontSize: 14, fontWeight: "600", color: c.text, maxWidth: "70%", numberOfLines: 1 }}>{taskDetail()?.task.title}</Text>
      </View></If>
      <If when={reply()}><View style={{ position: "absolute", top: 0, left: 0, right: 0, alignItems: "center", height: titleBarHeight, justifyContent: "center", pointerEvents: "none" }}>
        <Text testID="thread-title" style={{ fontSize: 14, fontWeight: "600", color: c.text }}>{t("回复", "Replies")}</Text>
      </View></If>
      <If when={!taskRecord() && !reply() && panel() !== "profile"}>
        <View style={{ position: "absolute", top: welcome.top(), opacity: traveling() ? 0 : conversationOpacity, display: welcome.centered() && slashMatches().length ? "none" : undefined,
          left: 0, right: 0, height: headerHeight, paddingTop: 8, pointerEvents: "box-none",
          alignItems: "center", justifyContent: "center", transform: [{ translateY: welcome.rise }, { translateX: welcome.sway }] }}>
          <If when={welcome.visible()}>
            <View style={{ position: "absolute", left: (chatColumn().width - welcome.width()) / 2 + 51,
              top: -26, height: 132, justifyContent: "center", opacity: welcome.hintOpacity, pointerEvents: "none" }}>
              <WelcomeHint width={welcome.width()} />
            </View>
          </If>
          <View style={{ alignItems: "center", gap: 3, transform: [{ translateX: welcome.side }, { scale: welcome.centered() ? 1.5 : welcome.scale }] }}>
            <View onFocusIn={() => avatarFocused.set(true)} onFocusOut={() => avatarFocused.set(false)}><Button testID="avatar" accessibilityLabel={t("打开助手面板", "Open agent panel")} onPress={() => ui.press("profile", openProfile)}><Avatar name={state()?.settings.name} photo={agentPhoto(agentId())} mascot={agentMascot(agentId())} tint={agentTint(agentId())} id="header-avatar" swimStart={welcome.departure()?.started ?? 0} size={68} state={avatarActivity()} pauseIdle={pauseIdleAvatar()} engaged={avatarFocused()} /></Button></View>
            <Button disabled={state()?.setup !== "ready"} accessibilityLabel={t("编辑助手", "Edit agent")} hoverStyle={{ backgroundColor: c.bubble }} onPress={() => ui.press("edit", () => editing.set(appearance(agentId()) ?? null))} style={{ paddingHorizontal: 10, paddingVertical: 2, borderRadius: 12, backgroundColor: welcome.centered() ? "transparent" : c.card, maxWidth: welcome.centered() ? (welcome.visible() ? 76 : chatColumn().width / 2) : chatColumn().width }}><Text style={{ fontSize: 12, color: c.text, numberOfLines: 1 }}>{state()?.settings.name ?? ""}</Text></Button>
          </View>
        </View>
      </If>
      <If when={!taskRecord() && !reply() && viewport().width < 640}><View style={{ position: "absolute", left: 8, top: 46 }}>
        <Action label={t("切换 Agent", "Agents")} onPress={() => rosterOpen.set(!rosterOpen())} />
      </View></If>
    </View>
    </View>
    }>{target => <Exchange target={target} me={agentId()} messages={exchangeMessages} size={appSettings.fontSize()} client={Jelli}
      identity={identity} close={closeExchange} open={id => { if (id === agentId()) closeExchange(); else if (appearance(id)) openAgent(id); }} />}</If>
    </View>
    </If>
    <If when={taskRecord()}><TaskSidebar /></If>
    <If when={!taskRecord() && (panel() === "profile" || edges().right > 0) ? state() : null}>{current =>
      <View style={{ width: edges().right, overflow: "hidden", pointerEvents: panel() === "profile" ? "auto" : "none",
        ...(edges().profile > layout().available ? { position: "absolute", top: 0, right: 0, bottom: 0 } : {}) }}>
      <View testID="task-panel" style={{ width: edges().profile, flex: 1,
        borderLeftWidth: 1, borderColor: profile.line, backgroundColor: dark() ? c.paper : "#ffffff" }}>
        <View style={{ alignItems: "center", paddingTop: 38, paddingHorizontal: 20, paddingBottom: 22 }}>
          <View style={{ ...row, gap: 4, position: "absolute", top: 14, right: 14 }}><If when={current().setup === "ready"}><SidebarIcon id="profile-edit" kind="settings" label={t("编辑助手", "Edit agent")} onPress={() => { const target = appearance(agentId()); if (target) editing.set(target); }} /></If><Action target="profile" label={t("关闭助手面板", "Close agent panel")} icon="×" shortcut="close" onPress={closePanel} /></View>
          <View style={{ opacity: traveling() ? 0 : 1 }}><Avatar photo={agentPhoto(agentId())} mascot={agentMascot(agentId())} tint={agentTint(agentId())} size={76} state={avatarActivity()} pauseIdle={pauseIdleAvatar()} /></View>
          <Text style={{ fontSize: 26, fontWeight: "600", color: profile.text, numberOfLines: 1, maxWidth: "100%", marginTop: 4 }}>{current().settings.name}</Text>
          <If when={current().setup === "ready"} else={<Action label={t("选择新连接", "Change connection")} onPress={() => { closePanel(); migrating.set(true); }} />}>
            <EngineSummary value={current().settings} open={() => ui.press("engine", () => engineOpen.set(true))} />
          </If>
        </View>
        <ProfileContent current={current()} />
      </View></View>
    }</If>
    <If when={!taskRecord() && traveling()}>
      <View testID="profile-avatar-transfer" style={{ position: "absolute", pointerEvents: "none", ...avatarPath() }}>
        <Avatar photo={agentPhoto(agentId())} mascot={agentMascot(agentId())} tint={agentTint(agentId())} size={76} state={avatarActivity()} pauseIdle={pauseIdleAvatar()} />
      </View>
    </If>
    <If when={!taskRecord() && layout().resizeLeft}><Divider side="left" /></If>
    <If when={layout().resizeRight}><Divider side="right" /></If>
    </View>
    <If when={appSettings.section()}><GlobalSettings press={ui.press} defaultAgentPermission={state()?.defaultAgentPermission ?? "ask"} setDefaultAgentPermission={async mode => {
      await Jelli.setDefaultAgentPermission(mode);
      await readSnapshot();
    }} channelEnabled={state()?.channelEnabled === true} setChannelEnabled={async enabled => {
      await Jelli.channelSetEnabled(enabled);
      await readSnapshot();
    }} client={Jelli} developer={developer} settings={appSettings} viewport={viewport()} /></If>
    <If when={reply()}><Dialog animation={reduceMotion() ? "none" : "fade"} testID="reply-panel" accessibilityLabel={t("引用回复", "Reply in thread")} closeOnEscape={!taskRecord() && !pickerActive() && !searchOpen() && !composing()} onOpen={() => replyInput?.focus()} onClose={() => mainInput?.focus()} onOpenChange={e => { if (!e.open) closeReply(); }}
      backdropStyle={{ backgroundColor: "transparent" }} style={{ position: "absolute", top: threadTop(), bottom: 0, left: chatColumn().x, width: chatColumn().width, backgroundColor: "transparent" }}>
      <View style={{ flex: 1, justifyContent: "center" }}>
        <Button accessibilityLabel={t("关闭引用回复", "Close thread")} onPress={() => ui.press("reply", closeReply)} style={{ flex: longThread() ? 0 : 1, minHeight: threadDismissHeight }} />
        <If when={longThread()} else={
          <Scroll ref={ref => { replyList = ref; }} testID="reply-messages" onScroll={e => {
            followThreadEnd = e.contentSize.height - e.size.height - e.offset.y <= 1;
          }} onLayout={e => animateThread(e.bounds.origin.y)} style={{ flexShrink: 1, ...threadStyle }}>
            <ThreadInset />
            <View style={{ paddingBottom: waitInset(true) + taskInset(true) }} onLayout={() => { if (followThreadEnd) replyList?.scrollToEnd({ animated: false }); }}>
              <Each of={threadRows()} key={m => m.id}>{m => <ThreadRow message={m} />}</Each>
            </View>
          </Scroll>
        }>
          <List ref={ref => { replyList = ref; }} testID="reply-messages" onLoadMoreAtStart={() => { void earlier.older(); }} each={threadRows()} keyExtractor={m => m.id}
            onScroll={e => { followThreadEnd = e.contentSize.height - e.size.height - e.offset.y <= 1; }}
            initialScrollAtEnd estimatedItemSize={replyHeight()} maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 1 }}
            onLayout={e => animateThread(e.bounds.origin.y)} style={{ flex: 1, ...threadStyle }} header={ThreadInset} contentStyle={{ paddingBottom: waitInset(true) + taskInset(true) }}>
            {m => <ThreadRow message={m} />}
          </List>
        </If>
        <Button accessibilityLabel={t("返回主对话", "Back to chat")} onPress={() => ui.press("reply", closeReply)} style={{ flex: longThread() ? 0 : 1, minHeight: threadDismissHeight }} />
      </View>
      <TaskFade inReply />
      <ReplyIndicator inReply />
      <If when={state()?.setup === "ready"}><ChatRecovery /></If>
      <If when={state()?.setup === "ready"}><Composer inReply /></If>
    </Dialog></If>
    <If when={engineOpen() && state()}><AgentEngineEditor client={Jelli} refresh={readSnapshot} manage={resume => appSettings.open("engines", resume)} agentId={agentId()} viewport={viewport()} photo={agentPhoto(agentId())} mascot={agentMascot(agentId())} tint={agentTint(agentId())} value={state()?.settings ?? defaultSettings} close={() => engineOpen.set(false)} /></If>
    <If when={creating()}>{animal => <IdentityEditor client={Jelli} viewport={viewport()} mascot={animal()} tint={mascots[animal()].fill} name=""
      mainKernel={appearance(mainAgentId())?.kernel ?? ""}
      save={async (name, mascot, tint, engine, photo) => {
        const id = await Jelli.createAssistant(name, mascot, tint, engine, photo ?? "");
        await polling;
        openAgent(id);
      }} close={() => creating.set(null)} />}</If>
    <If when={editing()}>{target => <IdentityEditor client={Jelli} viewport={viewport()} photo={agentPhoto(target().id)} mascot={agentMascot(target().id)} tint={agentTint(target().id)} name={target().name}
      save={async (name, mascot, tint, _engine, photo) => {
        await Jelli.renameAgent(target().id, name, mascot, tint, photo);
        await polling;
        await refresh();
      }} close={() => editing.set(null)} />}</If>
    <If when={change()}>{value => <AgentConfirmation change={value()} viewport={viewport()} close={() => change.set(null)}
      apply={() => applyChange(value())} inspect={() => { const id = value().target.id; change.set(null); openAgent(id); }} />}</If>
    <If when={searchOpen()}><Dialog animation={reduceMotion() ? "none" : "fade"} testID="agent-search" accessibilityLabel={t("搜索工作区", "Search workspace")} closeOnEscape={!composing()} onOpenChange={e => { if (!e.open) closeSearch(); }}
      backdropStyle={{ backgroundColor: "#0000002b" }} style={{ position: "absolute", ...searchFrame(), transform: [{ translateY: searchOffset }], padding: 9, borderRadius: 24, backgroundColor: c.card, boxShadow: "0 12px 44px rgba(0,0,0,0.14)" }}>
      <View style={{ ...row, height: 48, paddingHorizontal: 11, gap: 11 }}>
        <Canvas style={{ width: 21, height: 21 }} draw={cx => {
          cx.strokeStyle = c.muted;
          cx.lineWidth = 1.7;
          cx.stroke(new Path2D("M16 9.5a6.5 6.5 0 1 1-13 0a6.5 6.5 0 1 1 13 0M14 14L19 19"));
        }} />
        <Input testID="agent-search-input" accessibilityLabel={t("搜索工作区", "Search workspace")} autoFocus value={searchQuery()}
          onChange={e => prepareSearch(e.value)} onCompositionChange={e => composing.set(e.composing)}
          placeholder={viewport().width < 575 ? t("搜索工作区…", "Search workspace…") : t("搜索 Agent、消息、事项或文件名…", "Search agents, messages, tasks or filenames…")} onSubmit={() => { void openHit(results()[hitIndex()]); }}
          style={{ flex: 1, height: 42, fontSize: 17, color: c.text }} />
        <If when={viewport().width >= 700}><View style={{ ...row, gap: 3 }}>
          <Keycaps keys={keys.up} /><Keycaps keys={keys.down} />
          <Text style={{ color: c.muted, fontSize: 12, marginRight: 5 }}>{t("选择", "Select")}</Text>
          <Keycaps keys={keys.send} /><Text style={{ color: c.muted, fontSize: 12 }}>{t("打开", "Open")}</Text>
        </View></If>
      </View>
      <View style={{ height: searchListHeight() }}>
      <If when={results().length}><List ref={restoreSearchList} each={results()} keyExtractor={hitKey} estimatedItemSize={searchRowHeight}
        style={{ height: Math.max(0, searchListHeight() - 24), marginRight: -9 }} contentStyle={{ paddingRight: 12 }}>{(item, index) => <View>
        <If when={!index() || results()[index() - 1]?.kind !== item().kind}>
          <Text style={{ color: c.muted, fontSize: 12, height: searchHeadingHeight, paddingHorizontal: 10, paddingVertical: 7 }}>{searchGroups().find(([kind]) => kind === item().kind)?.[1]}</Text>
        </If>
        <Button testID={`search-${item().kind}-${item().kind === "agent" ? item().title : item().id}`} accessibilityLabel={item().kind === "agent" ? item().title : `${agentName(item().agentId)} · ${item().title}`}
          onPress={() => ui.press("hit", () => { void openHit(item()); })} hoverStyle={{ backgroundColor: c.rosterHover }}
          style={{ ...row, paddingHorizontal: 10, height: searchRowHeight, gap: 11, borderRadius: 12, backgroundColor: hitIndex() === index() ? c.bubble : "transparent" }}>
          <Avatar id={`search-avatar-${item().kind}-${index()}`} name={agentName(item().agentId)} photo={agentPhoto(item().agentId)} mascot={agentMascot(item().agentId)} tint={agentTint(item().agentId)} size={32} state="idle" static />
          <Text style={{ flex: 1, fontSize: 14, color: c.text, numberOfLines: 1 }}>{item().title.replace(/\s+/g, " ")}</Text>
          <Text style={{ maxWidth: "30%", fontSize: 12, color: c.muted, numberOfLines: 1 }}>{item().kind === "agent" ? (hitIndex() === index() ? "↵" : "") : agentName(item().agentId)}</Text>
        </Button></View>}</List></If>
      <If when={searchError() || (!loadingSearch() && !results().length)}><Text style={{ padding: 24, textAlign: "center", fontSize: 14, color: c.muted }}>{localizeError(searchError()) || t("没有找到匹配的结果", "No results found")}</Text></If>
      <View style={{ height: 24, alignItems: "center", justifyContent: "center" }}><If when={searchResults().capped}>
        <Text style={{ fontSize: 11, color: c.muted }}>{t("每类最多显示 100 项，请细化关键词", "Up to 100 per type; refine your search")}</Text>
      </If></View>
      </View>
    </Dialog></If>
    </>}>
      <AgentSetup client={Jelli} width={viewport().width} height={viewport().height} agentId={agentId()} initial={state()?.settings ?? defaultSettings} migration={state()?.setup === "migration"} photo={agentPhoto(agentId())} mascot={agentMascot(agentId())} tint={agentTint(agentId())} refresh={refresh} history={() => migrating.set(false)} />
    </If></If>
  </View>;
}