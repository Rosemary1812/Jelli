import { Canvas, computed, Path2D, signal, Text, View } from "nsh";
import { Button, Input, Switch } from "nsh/base";
import { Personal } from "personal/native";
import { c, dark, row } from "./palette";
import { dayLabel, clockTime } from "./sidebar-dates";

type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
type Routine = Snapshot["routines"][number];
const clock = new Path2D("M10 2.5a7.5 7.5 0 1 0 .01 0 M10 5.7v4.5l3 1.8");
const weekdays = ["", "一", "二", "三", "四", "五", "六", "日"];
const muted = () => dark() ? "#b5b2bc" : "#706e76";
const ended = (r: Routine) => ["completed", "cancelled"].includes(r.state);

function schedule(r: Routine) {
  if (r.state === "cancelled") return "已取消";
  if (r.state === "completed") return r.history[0]?.includes("failed") ? "执行失败" : "已触发";
  if (!r.enabled) return "已暂停";
  if (r.frequency === "once") {
    const at = Date.parse(r.nextAt);
    return `${dayLabel(at)} ${clockTime(at)} · 仅一次`;
  }
  const days = r.frequency === "daily" ? "每天" : r.weekdays.join(",") === "1,2,3,4,5" ? "工作日"
    : "每周" + r.weekdays.map(d => weekdays[d]).join("、");
  return `${days} ${r.time}`;
}

function historyLine(value: string) {
  const [seconds, detail] = value.split(" · ");
  const time = Number(seconds) * 1000;
  const status = detail.trim().split(" ")[0];
  const labels: Record<string,string> = { queued: "排队中", sending: "执行中", failed: "失败", interrupted: "已中断", sent: "已送达", cancelled: "已取消" };
  return `${dayLabel(time)} ${clockTime(time)} · ${detail.replace(status, labels[status] ?? status)}`;
}

function Link(p: { label: string; press: () => void; danger?: boolean }) {
  return <Button accessibilityLabel={p.label} onPress={p.press} hoverStyle={{ backgroundColor: c.bubble }}
    style={{ borderRadius: 8, paddingHorizontal: 6, paddingVertical: 5 }}>
    <Text style={{ fontSize: 12, color: p.danger ? "#ce5145" : muted() }}>{p.label}</Text>
  </Button>;
}

export function RoutinesSection(p: { snapshot: () => Snapshot | null; refresh: () => Promise<void> }) {
  const expanded = signal(false), selected = signal(""), showArchive = signal(false);
  const routines = computed(() => (p.snapshot()?.routines ?? [])
    .filter(r => !ended(r))
    .sort((a,b) => Number(b.enabled) - Number(a.enabled) || Date.parse(a.nextAt) - Date.parse(b.nextAt)));
  const archived = computed(() => (p.snapshot()?.routines ?? []).filter(ended));
  const visible = () => expanded() ? routines() : routines().slice(0, 5);
  function select(id: string) { selected.set(selected() === id ? "" : id); }
  return <View testID="routines-section" style={{ gap: 7 }}>
    <Text style={{ fontSize: 15, fontWeight: "600", color: c.text }}>定时任务</Text>
    <View style={{ backgroundColor: c.card, borderRadius: 15, borderWidth: 1, borderColor: c.line, padding: 5 }}>
      <If when={!routines().length}><Text style={{ color: muted(), fontSize: 13, padding: 12 }}>试试在聊天里说「半小时后提醒我晒衣服」</Text></If>
      <Each of={visible()} key={r => r.id}>{r => <RoutineRow routine={r} refresh={p.refresh}
        open={selected() === r().id} select={() => select(r().id)} />}</Each>
      <If when={routines().length > 5}>
        <View style={{ alignItems: "center", paddingTop: 4 }}><Link label={expanded() ? "收起" : "查看更多"} press={() => expanded.set(!expanded())} /></View>
      </If>
      <If when={archived().length > 0}>
        <View style={{ alignItems: "center" }}>
          <Link label={showArchive() ? "收起已结束的任务" : "查看已结束的任务"} press={() => showArchive.set(!showArchive())} />
        </View>
        <If when={showArchive()}>
          <Each of={archived()} key={r => r.id}>{r => <RoutineRow routine={r} refresh={p.refresh}
            open={selected() === r().id} select={() => select(r().id)} />}</Each>
        </If>
      </If>
    </View>
  </View>;
}

function RoutineRow(p: { routine: () => Routine; refresh: () => Promise<void>; open: boolean; select: () => void }) {
  const r = p.routine;
  const saving = signal(false), error = signal(""), draft = signal(""), version = signal(0), confirm = signal(false);
  async function save(operation: string, value: string, expected: number) {
    if (saving()) return;
    saving.set(true); error.set("");
    try {
      await Personal.changeSchedule(r().agentId, r().id, expected, operation, value);
      await p.refresh();
      confirm.set(false); version.set(0);
    } catch (e) { error.set("未能更改例行任务：" + String(e)); }
    finally { saving.set(false); }
  }
  function select() {
    version.set(0); confirm.set(false); error.set(""); p.select();
  }
  const once = () => r().frequency === "once";
  return <View style={{ borderRadius: 10, backgroundColor: p.open ? c.bubble : "transparent" }}>
    <View style={{ ...row, paddingHorizontal: 7, minHeight: 49 }}>
      <Button testID={`schedule-${r().id}`} accessibilityLabel={"查看定时任务 " + r().title} onPress={select}
        hoverStyle={{ backgroundColor: c.bubble }} style={{ ...row, flex: 1, borderRadius: 9, paddingVertical: 6 }}>
        <Canvas style={{ width: 20, height: 20 }} draw={ctx => {
          ctx.strokeStyle = muted(); ctx.lineWidth = 1.5; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke(clock);
        }} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ color: c.text, fontSize: 14, numberOfLines: 1 }}>{r().title}</Text>
          <Text style={{ color: muted(), fontSize: 12, numberOfLines: 1 }}>{schedule(r())}</Text>
        </View>
      </Button>
      <If when={!once() && !ended(r())} else={<Link label={p.open ? "⌃" : "›"} press={select} />}>
        <Switch testID={`routine-switch-${r().id}`} accessibilityLabel={`${r().enabled ? "暂停" : "启用"} ${r().title}`}
          checked={r().enabled} disabled={saving()} onChange={e => { void save("toggle", String(e.checked), r().version); }}
          hitSlop={5} style={{ padding: 2, borderRadius: 12 }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
          trackStyle={{ width: 34, height: 20, borderRadius: 10, backgroundColor: r().enabled ? c.accent : dark() ? "#63666d" : "#cfd2d2" }}
          thumbStyle={{ position: "absolute", top: 2, left: r().enabled ? 16 : 2, width: 16, height: 16, borderRadius: 8, backgroundColor: "#ffffff" }} />
      </If>
    </View>
    <If when={p.open}>
      <View style={{ paddingHorizontal: 12, paddingBottom: 9, gap: 6 }}>
        <Text style={{ fontSize: 13, color: c.text }}>{r().prompt}</Text>
        <Text style={{ fontSize: 12, color: muted() }}>{r().timezone + " · " + (r().action === "work" ? "助手执行" : r().notification === "accepted" ? "系统已登记" : r().notification === "already_delivered" ? "系统已投递" : r().notification === "unknown" ? "系统状态未知" : "应用内提醒")}</Text>
        <If when={!ended(r())}>
          <If when={version() > 0} else={<View style={row}>
            <Link label="修改时间" press={() => { draft.set(once() ? r().nextAt.slice(0, 16).replace("T", " ") : r().time); version.set(r().version); }} />
            <Link label={confirm() ? "确认取消" : "取消任务"} danger press={() => confirm() ? void save("cancel", "", r().version) : confirm.set(true)} />
          </View>}>
            <Input testID="schedule-time" accessibilityLabel="任务时间" value={draft()} onChange={e => draft.set(e.value)}
              style={{ height: 32, backgroundColor: c.card, color: c.text, borderRadius: 8, fontSize: 13, paddingHorizontal: 7 }} />
            <View style={row}><Link label="保存时间" press={() => void save(once() ? "reschedule" : "edit", draft(), version())} /><Link label="放弃修改" press={() => version.set(0)} /></View>
          </If>
        </If>
        <If when={r().history.length > 0}><Text style={{ color: muted(), fontSize: 12 }}>执行记录</Text></If>
        <Each of={r().history} key={line => line}>{line => <Text style={{ color: muted(), fontSize: 12 }}>{historyLine(line())}</Text>}</Each>
      </View>
    </If>
    <If when={error()}><Text style={{ color: "#ce5145", fontSize: 12, padding: 6 }}>{error()}</Text></If>
  </View>;
}
