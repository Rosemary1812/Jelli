import { cleanup, keymap, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Personal } from "personal/native";
import { c, row } from "./palette";
import { Note, SettingButton } from "./SettingsControls";
import { DebugMonitor, type DebugEvent } from "./DebugMonitor";
import { DebugScenes } from "./DebugScenes";
import { DebugCapture } from "./DebugCapture";

type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
const id = "developer-tools";

export function createDeveloperTools(snapshot: () => Snapshot | null) {
  const enabled = signal(false);
  const events = signal<DebugEvent[]>([]), error = signal(""), busy = signal(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  let reading = false, revision = 0;
  async function command(action: "read" | "clear" | "enable" | "disable") {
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
    if (!enabled()) return;
    Window.open(() => <Tools snapshot={snapshot} events={events} error={error} clear={() => { void command("clear"); }} />, {
      id, title: "水族馆 · 开发者工具", defaultSize: { width: 800, height: 720 },
      minSize: { width: 580, height: 420 }, closeOnPress: true,
    }).focus();
  }
  function toggle() {
    void command(enabled() ? "disable" : "enable");
  }
  cleanup(keymap.bind("mod+alt+d", open, { when: "always" }));
  cleanup(() => { revision++; clearInterval(timer); Window.get(id)?.close(); });
  return { enabled, toggle, open, error, busy };
}

export function DeveloperSettings(p: { tools: ReturnType<typeof createDeveloperTools>; close: () => void }) {
  const d = p.tools;
  return <View style={{ gap: 14 }}>
    <View style={{ ...row, justifyContent: "space-between" }}>
      <Text style={{ fontSize: 15, fontWeight: "600", color: c.text }}>调试模式</Text>
      <SettingButton label={d.enabled() ? "关闭调试" : "开启调试"} disabled={d.busy()} selected={d.enabled()} onPress={d.toggle} />
    </View>
    <Note text="开启后，后台在内存中记录最近 500 条事件，不采集消息正文和工具参数。关闭窗口仍会记录，关闭调试会清空记录。" />
    <If when={d.error()}><Note text={d.error()} error /></If>
    <If when={d.enabled()}>
      <View style={{ ...row, borderTopWidth: 1, borderColor: c.line, paddingTop: 12 }}>
        <SettingButton label="打开开发者工具" onPress={() => { p.close(); d.open(); }} />
        <Note text="⌘ ⌥ D" />
      </View>
    </If>
  </View>;
}

function Tools(p: { snapshot: () => Snapshot | null; events: () => DebugEvent[]; error: () => string; clear: () => void }) {
  const tab = signal("界面预览");
  return <View testID="developer-panel" style={{ flex: 1, backgroundColor: c.paper }}>
    <View style={{ ...row, backgroundColor: c.card, padding: 14, borderBottomWidth: 1, borderColor: c.line }}>
      <Each of={["界面预览", "运行监视", "本机样本"]}>{item =>
        <SettingButton label={item()} selected={tab() === item()} onPress={() => tab.set(item())} />
      }</Each>
      <View style={{ flex: 1 }} />
      <Text style={{ fontSize: 12, color: p.error() ? "#c35643" : c.muted }}>{p.error() ? "连接中断" : "记录中 · " + p.events().length}</Text>
    </View>
    <If when={p.error()}><Note error text={p.error()} /></If>
    <If when={tab() === "界面预览"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}><DebugScenes /></Scroll></If>
    <If when={tab() === "运行监视"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
      <DebugMonitor snapshot={p.snapshot} events={p.events} clear={p.clear} />
    </Scroll></If>
    <If when={tab() === "本机样本"}><Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
      <DebugCapture snapshot={p.snapshot} />
    </Scroll></If>
  </View>;
}
