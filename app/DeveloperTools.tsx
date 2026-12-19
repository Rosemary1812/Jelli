import { type JSX, cleanup, keymap, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Personal } from "personal/native";
import { c, row } from "./palette";
import { Note, SettingButton, SettingSwitch } from "./SettingsControls";
import { DebugMonitor, EventSummary, type DebugEvent } from "./DebugMonitor";
import { createSimulation, scenes } from "./simulation";
import { DebugCapture } from "./DebugCapture";

type RenderClient = (client: typeof Personal) => JSX.Element;
type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
const id = "developer-tools";

export function createDeveloperTools(snapshot: () => Snapshot | null, render?: RenderClient) {
  const enabled = signal(false);
  const events = signal<DebugEvent[]>([]), error = signal(""), busy = signal(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  let reading = false, revision = 0;
  async function command(action: "read" | "clear" | "enable" | "disable") {
    if (!render) { error.set("请在主窗口操作调试模式"); return; }
    const poll = action === "read";
    if (busy() || (poll && reading)) return;
    const request = ++revision;
    if (poll) reading = true;
    else busy.set(true);
    try {
      const raw = await Personal.debugEvents(action);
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
      error.set("调试服务暂时不可用，请检查后台连接后重试。");
    } finally {
      if (poll) reading = false;
      else busy.set(false);
    }
  }
  function open() {
    if (!enabled() || !render) return;
    Window.open(() => <Tools render={render} snapshot={snapshot} events={events} error={error} clear={() => { void command("clear"); }} />, {
      id, title: "水族馆 · 开发者工具", defaultSize: { width: 800, height: 720 },
      minSize: { width: 580, height: 420 }, closeOnPress: true,
    }).focus();
  }
  const recent = () => events().slice(-5).reverse();
  function route(event: DebugEvent) {
    const agents = snapshot()?.agents;
    return [event.from, event.to].filter(Boolean).map(id => agents?.find(a => a.id === id)?.name ?? id).join(" → ");
  }
  function toggle() {
    void command(enabled() ? "disable" : "enable");
  }
  if (render) cleanup(keymap.bind("mod+alt+d", open, { when: "always" }));
  if (render) cleanup(() => { revision++; clearInterval(timer); Window.get(id)?.close(); });
  return { enabled, toggle, open, error, busy, recent, route };
}

function DebugRule(p: { label: string; text: string }) {
  return <View style={{ ...row, alignItems: "flex-start", borderTopWidth: 1, borderColor: c.line, paddingVertical: 13 }}>
    <Text style={{ width: 78, fontSize: 13, lineHeight: 19, fontWeight: "500", color: c.text }}>{p.label}</Text>
    <View style={{ flex: 1 }}><Note text={p.text} /></View>
  </View>;
}

export function DeveloperSettings(p: { tools: ReturnType<typeof createDeveloperTools>; close: () => void }) {
  const d = p.tools;
  return <View style={{ gap: 14 }}>
    <View style={{ ...row, justifyContent: "space-between" }}>
      <Text style={{ fontSize: 15, fontWeight: "600", color: c.text }}>调试模式</Text>
      <SettingSwitch id="debug-switch" label={d.enabled() ? "关闭调试" : "开启调试"}
        checked={d.enabled()} disabled={d.busy()} change={d.toggle} />
    </View>
    <View>
      <DebugRule label="记录范围" text="开启后，后台在内存中记录最近 500 条事件。" />
      <DebugRule label="隐私" text="不采集消息正文和工具参数。" />
      <DebugRule label="清空规则" text="关闭窗口仍会记录，关闭调试会清空记录。" />
    </View>
    <If when={d.error()}><Note text={d.error()} error /></If>
    <If when={d.enabled()}>
      <View style={{ ...row, borderTopWidth: 1, borderColor: c.line, paddingTop: 12, flexWrap: "wrap" }}>
        <Text style={{ flex: 1, fontSize: 14, fontWeight: "600", color: c.text }}>最近事件</Text>
        <SettingButton label="打开开发者工具" onPress={() => { p.close(); d.open(); }} />
        <Note text="⌘ ⌥ D" />
      </View>
      <If when={!d.recent().length}><Note text="暂无相关事件" /></If>
      <Each of={d.recent()} key={e => e.id}>{event =>
        <EventSummary event={event()} route={d.route(event())} />
      }</Each>
    </If>
  </View>;
}

function Tools(p: { render: RenderClient; snapshot: () => Snapshot | null; events: () => DebugEvent[]; error: () => string; clear: () => void }) {
  const session = signal<{ id: number; scene: string }[]>([]);
  let sequence = 0;
  const windowId = "developer-simulation";
  function simulate(scene: string) {
    session.set([{ id: ++sequence, scene }]);
    Window.open(() => <View style={{ flex: 1 }}>
      <Each of={session()} key={s => s.id}>{s => <Simulation scene={s().scene} render={p.render} />}</Each>
    </View>, {
      id: windowId, title: "水族馆 · 模拟数据", defaultSize: { width: 1000, height: 780 }, closeOnPress: true,
    }).focus();
  }
  cleanup(() => Window.get(windowId)?.close());
  const tab = signal("场景模拟");
  return <View testID="developer-panel" style={{ flex: 1, backgroundColor: c.paper }}>
    <View style={{ ...row, backgroundColor: c.card, padding: 14, borderBottomWidth: 1, borderColor: c.line }}>
      <Each of={["场景模拟", "运行监视", "本机样本"]}>{item =>
        <SettingButton label={item()} selected={tab() === item()} onPress={() => tab.set(item())} />
      }</Each>
      <View style={{ flex: 1 }} />
      <Text style={{ fontSize: 12, color: p.error() ? "#c35643" : c.muted }}>{p.error() ? "连接中断" : "记录中 · " + p.events().length}</Text>
    </View>
    <If when={p.error()}><Note error text={p.error()} /></If>
    <If when={tab() === "场景模拟"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}><View style={{ gap: 16 }}>
      <Note text="选择场景，在独立窗口打开水族馆。每次选择都会重置模拟数据，不会向真实助手发送消息或执行审批。" />
      <View style={{ ...row, flexWrap: "wrap" }}>
        <Each of={scenes}>{scene => <SettingButton id={"scene-" + scene()} label={scene()} selected={session()[0]?.scene === scene()} onPress={() => simulate(scene())} />}</Each>
      </View>
    </View></Scroll></If>
    <If when={tab() === "运行监视"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
      <DebugMonitor snapshot={p.snapshot} events={p.events} clear={p.clear} />
    </Scroll></If>
    <If when={tab() === "本机样本"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
      <DebugCapture snapshot={p.snapshot} />
    </Scroll></If>
  </View>;
}

function Simulation(p: { scene: string; render: RenderClient }) {
  return p.render(createSimulation(p.scene));
}
