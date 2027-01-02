import { t } from "./i18n";
import { type JSX, cleanup, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { JelliModule } from "jelli/native";
import { c, row } from "./palette";
import { Note, SettingButton, SettingSwitch } from "./SettingsControls";
import { DebugMonitor, type DebugEvent } from "./DebugMonitor";
import { createSimulation, scenes } from "./simulation";
import { Responsiveness } from "./Responsiveness";
import { DebugCapture } from "./DebugCapture";

type RenderClient = (client: JelliModule) => JSX.Element;
type Snapshot = Awaited<ReturnType<JelliModule["snapshot"]>>;
const id = "developer-tools";
const englishLabels: Record<string, string> = {
  场景模拟: "Scenarios", 运行监视: "Monitor", 本机样本: "Local sample", 响应诊断: "Responsiveness",
  单个审批: "One approval", 三个审批: "Three approvals", 超长命令: "Long command", 审批断线: "Approval offline",
  会话: "Chat", 正在思考: "Thinking", 正在回复: "Responding", 正在等待: "Waiting",
  任务委派: "Delegated", 执行中: "Running", 已完成: "Completed", 执行失败: "Failed", 已停止: "Stopped",
  文件: "Files", 交互页面: "Interactive page",
  实验性功能: "Experiments", Telegram: "Telegram", 请示频道: "Requests", 会话恢复: "Session recovery", 跨会话审批: "Multi-session approvals", 消息重试: "Retry message",
};

export function createDeveloperTools(Jelli: JelliModule, snapshot: () => Snapshot | null, render?: RenderClient) {
  const enabled = signal(false);
  const events = signal<DebugEvent[]>([]), error = signal(""), busy = signal(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  let reading = false, revision = 0;
  async function command(action: "read" | "clear" | "enable" | "disable") {
    if (!render) { error.set("main"); return; }
    const poll = action === "read";
    if (busy() || (poll && reading)) return;
    const request = ++revision;
    if (poll) reading = true;
    else busy.set(true);
    try {
      const raw = await Jelli.debugEvents(action);
      if (request !== revision) return;
      const result = JSON.parse(raw) as { enabled: boolean; events: DebugEvent[] };
      error.set("");
      enabled.set(result.enabled);
      if (!poll || events().at(-1)?.id !== result.events.at(-1)?.id) events.set(result.events);
      if (!result.enabled) {
        clearInterval(timer);
        timer = undefined;
        events.set([]);
        Window.get(id)?.close();
      } else if (!timer) {
        let ticks = 0;
        timer = setInterval(() => {
          if (Window.get(id) || ++ticks % 5 === 0) void command("read");
        }, 1000);
      }
    } catch {
      error.set("offline");
    } finally {
      if (poll) reading = false;
      else busy.set(false);
    }
  }
  const errorText = () => error() === "main" ? t("请在主窗口操作调试模式", "Change debug mode in the main window.")
    : error() ? t("调试服务暂时不可用，请检查后台连接后重试。", "Debug service unavailable. Check the connection and retry.") : "";
  function open() {
    if (!enabled() || !render) return;
    Window.open(() => <Tools client={Jelli} render={render} snapshot={snapshot} events={events} error={errorText} clear={() => { void command("clear"); }} />, {
      id, title: t("水母 · 开发者工具", "Jelli · Developer tools"), defaultSize: { width: 800, height: 720 },
      minSize: { width: 580, height: 420 }, closeOnPress: true,
    }).focus();
  }
  function toggle() {
    void command(enabled() ? "disable" : "enable");
  }
  if (render) cleanup(() => { revision++; clearInterval(timer); Window.get(id)?.close(); Window.get("response-log")?.close(); });
  function openLog() {
    Window.open(() => <Scroll style={{ flex: 1, backgroundColor: c.paper }} contentStyle={{ padding: 20 }}>
      <Responsiveness client={Jelli} />
    </Scroll>, { id: "response-log", title: t("水母 · 响应诊断", "Jelli · Responsiveness"),
      defaultSize: { width: 800, height: 720 }, minSize: { width: 580, height: 420 }, closeOnPress: true }).focus();
  }
  return { enabled, toggle, open, error: errorText, busy, openLog: render && typeof Jelli.interactionLog === "function" ? openLog : undefined };
}

export function DeveloperSettings(p: { tools: ReturnType<typeof createDeveloperTools>; close: () => void }) {
  const d = p.tools;
  return <View style={{ gap: 8, borderTopWidth: 1, borderColor: c.line, paddingTop: 18 }}>
    <View style={{ ...row, gap: 18 }}>
      <View style={{ flex: 1, gap: 6 }}>
        <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("开发者模式", "Developer mode")}</Text>
        <Note text={t("开启后，后台在内存中记录最近 500 条事件，不采集消息正文和工具参数。", "Keep the latest 500 events in memory without message text or tool arguments.")} />
        <Note text={t("关闭窗口仍会记录，关闭开发者模式会清空运行监视。", "Recording continues after you close the window. Turning off developer mode clears the monitor.")} />
      </View>
      <SettingSwitch feedback id="debug-switch" label={d.enabled() ? t("关闭开发者模式", "Disable developer mode") : t("开启开发者模式", "Enable developer mode")}
        checked={d.enabled()} disabled={d.busy()} change={d.toggle} />
    </View>
    <If when={!!d.openLog}>
      <View style={{ ...row, gap: 12 }}>
        <View style={{ flex: 1 }}><Note text={t("本机响应记录默认开启，重启后仍保留。可在响应诊断中关闭并清空。", "Local response logging is on by default and survives restarts. Disable and erase it in Responsiveness.")} /></View>
        <SettingButton feedback label={t("响应诊断", "Responsiveness")} onPress={() => { p.close(); d.openLog?.(); }} />
      </View>
    </If>
    <If when={d.error()}><Note text={d.error()} error /></If>
    <If when={d.enabled()}>
      <View style={row}>
        <SettingButton feedback label={t("打开开发者工具", "Open developer tools")} onPress={() => { p.close(); d.open(); }} />
      </View>
    </If>
  </View>;
}

function Tools(p: { client: JelliModule; render: RenderClient; snapshot: () => Snapshot | null; events: () => DebugEvent[]; error: () => string; clear: () => void }) {
  const session = signal<{ id: number; scene: string }[]>([]);
  let sequence = 0;
  const windowId = "developer-simulation";
  function simulate(scene: string) {
    session.set([{ id: ++sequence, scene }]);
    Window.open(() => <View testID="developer-simulation-content" style={{ flex: 1 }}>
      <Each of={session()} key={s => s.id}>{s => <Simulation scene={s().scene} render={p.render} />}</Each>
    </View>, {
      id: windowId, title: t("水母 · 模拟数据", "Jelli · Simulated data"), defaultSize: { width: 1000, height: 780 }, closeOnPress: true,
    }).focus();
  }
  cleanup(() => Window.get(windowId)?.close());
  const tab = signal("场景模拟");
  const tabs = typeof p.client.interactionLog === "function" ? ["场景模拟", "运行监视", "响应诊断", "本机样本"] : ["场景模拟", "运行监视", "本机样本"];
  return <View testID="developer-panel" style={{ flex: 1, backgroundColor: c.paper }}>
    <View style={{ ...row, backgroundColor: c.card, padding: 14, borderBottomWidth: 1, borderColor: c.line }}>
      <Each of={tabs}>{item =>
        <SettingButton label={t(item(), englishLabels[item()])} selected={tab() === item()} onPress={() => tab.set(item())} />
      }</Each>
      <View style={{ flex: 1 }} />
      <Text style={{ fontSize: 12, color: p.error() ? "#c35643" : c.muted }}>{p.error() ? t("连接中断", "Disconnected") : t("运行监视 · ", "Monitor · ") + p.events().length}</Text>
    </View>
    <If when={p.error()}><Note error text={p.error()} /></If>
    <If when={tab() === "场景模拟"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}><View style={{ gap: 16 }}>
      <Note text={t("选择场景，在独立窗口打开水母。每次选择都会重置模拟数据，不会向真实助手发送消息或执行审批。", "Choose a scenario to open Jelli in a separate window. Each selection resets the sample data. Messages and approvals stay in the simulation.")} />
      <View style={{ ...row, flexWrap: "wrap" }}>
        <Each of={scenes}>{scene => <SettingButton id={"scene-" + scene()} label={t(scene(), englishLabels[scene()])} selected={session()[0]?.scene === scene()} onPress={() => simulate(scene())} />}</Each>
      </View>
    </View></Scroll></If>
    <If when={tab() === "运行监视"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
      <DebugMonitor snapshot={p.snapshot} events={p.events} clear={p.clear} />
    </Scroll></If>
    <If when={tab() === "响应诊断"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
      <Responsiveness client={p.client} />
    </Scroll></If>
    <If when={tab() === "本机样本"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
      <DebugCapture snapshot={p.snapshot} />
    </Scroll></If>
  </View>;
}

function Simulation(p: { scene: string; render: RenderClient }) {
  return p.render(createSimulation(p.scene));
}
