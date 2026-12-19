import { Canvas, Scroll, computed, Path2D, signal, Text, View } from "nsh";
import { Button, Dialog, Input, Switch } from "nsh/base";
import type { Personal } from "personal/native";
import { c, dark, row } from "./palette";
import { dayLabel, clockTime } from "./sidebar-dates";

type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
type Routine = Snapshot["routines"][number];
const clock = new Path2D("M10 3a7 7 0 1 0 .01 0 M10 6.5V10H6.5");
const weekdays = ["", "一", "二", "三", "四", "五", "六", "日"];
const muted = () => dark() ? "#b5b2bc" : "#706e76";
const listText = () => ({ fontSize: 13.1, lineHeight: 18, fontFamily: "PingFang SC", fontWeight: "300" as const, color: dark() ? muted() : "#666666" });
const ended = (r: Routine) => ["completed", "cancelled"].includes(r.state);

function displayTime(time: string) {
  const hour = Number(time.slice(0, 2));
  return `${hour < 12 ? "上午" : "下午"} ${hour % 12 || 12}:${time.slice(3, 5)}`;
}

function schedule(r: Routine) {
  if (r.state === "queued") return "排队中";
  if (r.state === "cancelled") return "已取消";
  if (r.state === "completed") return r.history[0]?.includes("failed") ? "执行失败" : "已触发";
  if (!r.enabled) return "已暂停";
  if (r.frequency === "once") {
    const at = Date.parse(r.nextAt);
    const day = dayLabel(at).replace(/ /g, "");
    return `${day} ${displayTime(clockTime(at))} · 仅一次`;
  }
  return `${repeatDays(r)} ${displayTime(r.time)} 左右`;
}

function repeatDays(r: Routine) {
  return r.frequency === "daily" ? "每天" : r.weekdays.join(",") === "1,2,3,4,5" ? "工作日"
    : "每周" + r.weekdays.map(d => weekdays[d]).join("、");
}

function historyLine(value: string) {
  const [seconds, detail] = value.split(" · ");
  const time = Number(seconds) * 1000;
  const status = detail.trim().split(" ")[0];
  const labels: Record<string,string> = { queued: "排队中", skipped: "已跳过", sending: "执行中", failed: "失败", interrupted: "已中断", sent: "已送达", cancelled: "已取消" };
  return `${dayLabel(time)} ${clockTime(time)} · ${detail.replace(status, labels[status] ?? status)}`;
}

function Link(p: { label: string; press: () => void; danger?: boolean }) {
  return <Button accessibilityLabel={p.label} onPress={p.press} hoverStyle={{ backgroundColor: c.bubble }}
    style={{ ...row, gap: 5, borderRadius: 8, paddingHorizontal: 4, paddingVertical: 5 }}>
    <If when={p.danger}><Canvas style={{ width: 14, height: 14 }} draw={ctx => {
      ctx.strokeStyle = "#d43841"; ctx.lineWidth = 1.15; ctx.stroke(new Path2D("M1 3h12M5 3V1h4v2M3 3v10h8V3M6 5v6M8 5v6"));
    }} /></If>
    <Text style={{ fontSize: 13, color: p.danger ? "#d43841" : muted() }}>{p.label}</Text>
  </Button>;
}

type Size = { width: number; height: number };

export function RoutinesSection(p: { client: typeof Personal; viewport: Size; snapshot: () => Snapshot | null; refresh: () => Promise<void> }) {
  const expanded = signal(false), selected = signal(""), showArchive = signal(false);
  const routines = computed(() => (p.snapshot()?.routines ?? [])
    .filter(r => !ended(r))
    .sort((a,b) => Number(b.enabled) - Number(a.enabled) || Date.parse(a.nextAt) - Date.parse(b.nextAt)));
  const archived = computed(() => (p.snapshot()?.routines ?? []).filter(ended));
  const visible = () => expanded() ? routines() : routines().slice(0, 5);
  function select(id: string) { selected.set(selected() === id ? "" : id); }
  const populated = () => routines().length > 0 || archived().length > 0;
  return <View testID="routines-section" style={{ gap: 9, paddingBottom: populated() ? 3 : 0, width: "100%", maxWidth: populated() ? 287 : "100%", alignSelf: "center" }}>
    <Text style={populated() ? { ...listText(), paddingLeft: 11 } : { fontSize: 14, fontWeight: "600", color: c.text }}>定时任务</Text>
    <If when={populated()} else={
      <View testID="routines-empty" style={{ alignItems: "center", paddingVertical: 24, gap: 5 }}>
        <Text style={{ fontSize: 14, color: muted() }}>试试在聊天里说</Text>
        <Text style={{ fontSize: 14, color: muted() }}>「每天早上九点提醒我喝水」</Text>
      </View>
    }>
      <View style={{ backgroundColor: c.card, borderRadius: 12, borderWidth: 0.5, borderColor: dark() ? c.line : "#ececec", paddingVertical: 4, paddingLeft: 11, paddingRight: 10 }}>
        <Each of={visible()} key={r => r.id}>{r => <RoutineRow client={p.client} viewport={p.viewport} routine={r} refresh={p.refresh}
          open={selected() === r().id} select={() => select(r().id)} />}</Each>
        <If when={routines().length > 5}>
          <View style={{ alignItems: "center", paddingTop: 4 }}><Link label={expanded() ? "收起" : "查看更多"} press={() => expanded.set(!expanded())} /></View>
        </If>
        <If when={archived().length > 0}>
          <View style={{ alignItems: "center" }}>
            <Link label={showArchive() ? "收起已结束的任务" : "查看已结束的任务"} press={() => showArchive.set(!showArchive())} />
          </View>
          <If when={showArchive()}>
            <Each of={archived()} key={r => r.id}>{r => <RoutineRow client={p.client} viewport={p.viewport} routine={r} refresh={p.refresh}
              open={selected() === r().id} select={() => select(r().id)} />}</Each>
          </If>
        </If>
      </View>
    </If>
  </View>;
}

function RoutineRow(p: { client: typeof Personal; viewport: Size; routine: () => Routine; refresh: () => Promise<void>; open: boolean; select: () => void }) {
  const r = p.routine;
  const editing = signal(false);
  const saving = signal(false), error = signal(""), draft = signal(""), version = signal(0), confirm = signal(false);
  async function save(operation: string, value: string, expected: number) {
    if (saving()) return;
    saving.set(true); error.set("");
    try {
      await p.client.changeSchedule(r().agentId, r().id, expected, operation, value);
      if (operation === "cancel") p.select();
      await p.refresh();
      confirm.set(false); version.set(0); editing.set(false);
    } catch (e) { error.set("未能更改例行任务：" + String(e)); }
    finally { saving.set(false); }
  }
  const more = signal(false);
  function select() {
    more.set(false); editing.set(false);
    version.set(0); confirm.set(false); error.set(""); p.select();
  }
  const once = () => r().frequency === "once";
  const width = () => Math.min(440, p.viewport.width - 32);
  const height = () => Math.min(p.viewport.height - 32, editing() || r().history.length ? 600 : more() ? 520 : 480);
  const long = signal(false);
  const active = () => !ended(r()) && r().enabled;
  const label = () => ({ fontSize: 13, color: muted() });
  const value = () => ({ fontSize: 15, lineHeight: 22, color: c.text });
  return <View>
    <View style={{ ...row, gap: 6, minHeight: 48 }}>
      <Button testID={`schedule-${r().id}`} accessibilityLabel={"查看定时任务 " + r().title} onPress={select}
        style={{ ...row, gap: 8, flex: 1, minHeight: 48 }}>
        <Canvas style={{ width: 20, height: 20 }} draw={ctx => {
          ctx.strokeStyle = dark() ? muted() : "#949494"; ctx.lineWidth = 1.25; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke(clock);
        }} />
        <View style={{ flex: 1 }}>
          <Text style={{ ...listText(), color: dark() ? c.text : "#1d1d1d", numberOfLines: 1 }}>{r().title}</Text>
          <Text style={{ ...listText(), numberOfLines: 1 }}>{schedule(r())}</Text>
        </View>
      </Button>
      <If when={!ended(r()) && r().state !== "queued"}>
        <Switch testID={`routine-switch-${r().id}`} accessibilityLabel={`${r().enabled ? "暂停" : "启用"} ${r().title}`}
          checked={r().enabled} disabled={saving()} onChange={e => { void save("toggle", String(e.checked), r().version); }}
          hitSlop={5} style={{ padding: 2, borderRadius: 12 }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
          trackStyle={{ width: 32, height: 20, borderRadius: 10, borderWidth: 0.5, borderColor: r().enabled ? "#187ff8" : dark() ? "#63666d" : "#dddddd", backgroundColor: r().enabled ? "#187ff8" : dark() ? "#63666d" : "#ededed" }}
          thumbStyle={{ position: "absolute", top: 1.5, left: r().enabled ? 13.5 : 1.5, width: 16, height: 16, borderRadius: 8, backgroundColor: "#ffffff", boxShadow: "0 0.5px 1.6px rgba(0,0,0,0.12)" }} />
      </If>
    </View>
    <If when={p.open}>
      <Dialog testID="routine-detail" accessibilityLabel="定时任务详情" onOpenChange={e => { if (!e.open) select(); }}
        backdropStyle={{ backgroundColor: "#00000080" }}
        style={{ position: "absolute", top: (p.viewport.height - height()) / 2, left: (p.viewport.width - width()) / 2,
          width: width(), height: height(), backgroundColor: c.card, borderRadius: 22, padding: 20, gap: 14 }}>
        <View style={{ ...row, justifyContent: "space-between" }}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ fontSize: 18, fontWeight: "600", color: c.text, numberOfLines: 2 }}>{r().title}</Text>
            <Text style={{ fontSize: 13, color: muted() }}>{active() ? "已启用" : schedule(r())}</Text>
          </View>
          <Button accessibilityLabel="关闭详情" onPress={select} style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center" }}>
            <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
              ctx.strokeStyle = muted(); ctx.lineWidth = 1.4; ctx.stroke(new Path2D("M3 3L13 13M13 3L3 13"));
            }} />
          </Button>
        </View>
        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 14 }}>
          <View style={{ gap: 5 }}>
            <Text style={label()}>执行计划</Text>
            <Text style={value()}>{once() ? "仅一次" : repeatDays(r()) + " " + r().time}</Text>
          </View>
          <If when={(active() || (once() && r().state === "paused")) && !!r().nextAt}><View style={{ gap: 5 }}>
            <Text style={label()}>{active() ? "下次执行" : "原定时间"}</Text>
            <Text style={value()}>{r().nextAt.slice(0, 16).replace("T", " ") + " · " + r().timezone}</Text>
          </View></If>
          <View style={{ gap: 5 }}>
            <Text style={label()}>执行方式</Text>
            <Text style={value()}>{r().mode === "standalone" ? "独立执行，结果发回本对话" : "在本对话执行，忙时排队"}</Text>
          </View>
          <View style={{ gap: 5 }}>
            <Text style={label()}>原始需求</Text>
            <Text style={value()}>{r().originalRequest}</Text>
          </View>
          <View style={{ gap: 5 }}>
            <View style={{ ...row, justifyContent: "space-between" }}>
              <Text style={label()}>任务指令</Text>
              <If when={!ended(r()) && r().state !== "queued" && !version()}><Link label="编辑指令" press={() => {
                confirm.set(false); draft.set(r().prompt); editing.set(true); version.set(r().version);
              }} /></If>
            </View>
            <If when={editing()} else={<View>
            <If when={more()} else={<Button accessibilityLabel="查看任务指令" disabled={!long()} onPress={() => more.set(true)}>
              <Text onTextLayout={e => long.set(e.lines[0]?.text !== r().prompt)} style={{ ...value(), numberOfLines: 1 }}>{r().prompt}</Text>
            </Button>}>
              <Text testID="routine-full-prompt" style={value()}>{r().prompt}</Text>
            </If>
            <If when={long()}><Button accessibilityLabel={more() ? "收起指令" : "显示更多"} onPress={() => more.set(!more())} style={{ alignSelf: "flex-start", paddingVertical: 4 }}>
              <Text style={{ color: muted(), fontSize: 13 }}>{more() ? "收起" : "显示更多"}</Text>
            </Button></If>
            </View>}>
              <Input multiline testID="schedule-prompt" accessibilityLabel="任务指令内容" value={draft()} onChange={e => draft.set(e.value)}
                style={{ height: 126, backgroundColor: dark() ? "#1c1c20" : "#dcdee2", color: c.text, borderRadius: 8, fontSize: 15, padding: 8 }} />
            </If>
          </View>
          <If when={!!r().lastResult}><View style={{ gap: 5 }}>
            <Text style={label()}>最近结果</Text>
            <Text style={value()}>{r().lastResult}</Text>
          </View></If>
          <If when={r().history.length > 0}><Text style={label()}>执行记录</Text></If>
          <Each of={r().history} key={line => line}>{line => <Text style={value()}>{historyLine(line())}</Text>}</Each>
        </Scroll>
        <If when={!ended(r())}>
          <If when={version() > 0} else={<View style={{ ...row, justifyContent: "space-between" }}>
            <Link label={confirm() ? "确认取消" : "取消任务"} danger press={() => confirm() ? void save("cancel", "", r().version) : confirm.set(true)} />
            <View style={row}>
              <If when={r().state !== "queued"}><Action label={r().enabled ? "暂停" : "恢复"} press={() => void save("toggle", String(!r().enabled), r().version)} /></If>
              <If when={r().state !== "queued"}><Action label="修改时间" press={() => { confirm.set(false); draft.set(once() ? r().nextAt.slice(0, 16).replace("T", " ") : r().time); version.set(r().version); }} /></If>
            </View>
          </View>}>
            <If when={!editing()}><Input testID="schedule-time" accessibilityLabel="任务时间" value={draft()} onChange={e => draft.set(e.value)}
              style={{ height: 32, backgroundColor: c.bubble, color: c.text, borderRadius: 8, fontSize: 15, paddingHorizontal: 7 }} /></If>
            <View style={row}><Action label={editing() ? "保存指令" : "保存时间"} press={() => void save(editing() ? "prompt" : once() ? "reschedule" : "edit", draft(), version())} /><Link label="放弃修改" press={() => { editing.set(false); version.set(0); }} /></View>
          </If>
        </If>
        <If when={error()}><Text style={{ color: "#ce5145", fontSize: 12 }}>{error()}</Text></If>
      </Dialog>
    </If>
    <If when={!p.open && error()}><Text style={{ color: "#ce5145", fontSize: 12, padding: 6 }}>{error()}</Text></If>
  </View>;
}

function Action(p: { label: string; press: () => void }) {
  return <Button accessibilityLabel={p.label} onPress={p.press} hoverStyle={{ backgroundColor: c.line }}
    style={{ ...row, gap: 5, backgroundColor: dark() ? c.bubble : "#f2f2f2", borderRadius: 16, paddingHorizontal: 12, height: 32 }}>
    <Canvas style={{ width: 14, height: 14 }} draw={ctx => {
      ctx.strokeStyle = c.text; ctx.lineWidth = 1.25; ctx.lineJoin = "round"; ctx.lineCap = "round";
      ctx.stroke(new Path2D(p.label === "暂停" ? "M4 2v10M10 2v10" : p.label === "恢复" ? "M3 2l9 5-9 5Z" : p.label === "保存时间" ? "M2 7l3 3 7-7" : "M2 12V8l7-7 4 4-7 7ZM8 2l4 4"));
    }} />
    <Text style={{ fontSize: 13, color: c.text }}>{p.label}</Text>
  </Button>;
}
