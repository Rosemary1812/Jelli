import { Canvas, colorScheme, Path2D, signal, Text, View } from "nsh";
import { Button, Switch } from "nsh/base";
import { Personal } from "personal/native";

type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
type Routine = Snapshot["routines"][number];

const dark = () => colorScheme() === "dark";
const ink = () => dark() ? "#eeeeee" : "#232b32";
const muted = () => dark() ? "#acaeb4" : "#616c73";
const accent = () => dark() ? "#91acff" : "#345fce";
const clock = new Path2D("M10 3a7 7 0 1 0 .1 0 M10 6v4l3 2");
const weekdays = ["", "一", "二", "三", "四", "五", "六", "日"];

function schedule(routine: Routine) {
  let days = "每天";
  if (routine.frequency === "weekly") {
    days = routine.weekdays.join(",") === "1,2,3,4,5"
      ? "周一至周五"
      : routine.weekdays.map(day => `周${weekdays[day]}`).join("、");
  }
  return `${days} ${routine.time} · ${routine.timezone}`;
}

export function RoutinesSection(p: { snapshot: () => Snapshot | null; refresh: () => Promise<void> }) {
  const expanded = signal(false);
  const routines = () => p.snapshot()?.routines ?? [];
  const visible = () => expanded() ? routines() : routines().slice(0, 2);

  async function setEnabled(id: string, enabled: boolean) {
    const state = p.snapshot();
    if (!state) return;
    await Personal.setRoutineEnabled(state.selectedAgentId, id, enabled);
    await p.refresh();
  }

  return <View testID="routines-section" style={{ gap: 4, paddingBottom: 8, borderBottomWidth: 1, borderColor: dark() ? "#38363d" : "#e4e5e3" }}>
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 26 }}>
      <Text style={{ flex: 1, fontSize: 15, fontWeight: "600", color: ink() }}>例行任务</Text>
      <If when={routines().length > 2}>
        <Button testID="routine-disclosure" accessibilityLabel={expanded() ? "收起例行任务" : `展开全部 ${routines().length} 项`} onPress={() => expanded.set(!expanded())}
          style={{ paddingHorizontal: 4, paddingVertical: 5, borderRadius: 5 }} focusVisibleStyle={{ borderWidth: 1, borderColor: accent() }}>
          <Text style={{ fontSize: 12, color: accent() }}>{expanded() ? "收起" : `展开全部 ${routines().length} 项`}</Text>
        </Button>
      </If>
    </View>
    <If when={!routines().length}><Text style={{ fontSize: 13, color: muted(), lineHeight: 20, paddingVertical: 6 }}>在聊天中说「每天上午九点提醒我查看日程」即可创建。</Text></If>
    <Each of={visible()} key={r => r.id}>{routine => <RoutineRow routine={routine} setEnabled={setEnabled} />}</Each>
  </View>;
}

function RoutineRow(p: { routine: () => Routine; setEnabled: (id: string, enabled: boolean) => Promise<void> }) {
  const saving = signal(false), error = signal("");
  async function toggle(enabled: boolean) {
    if (saving()) return;
    error.set("");
    saving.set(true);
    try { await p.setEnabled(p.routine().id, enabled); }
    catch (cause) { error.set(`未能更改例行任务：${String(cause)}`); }
    finally { saving.set(false); }
  }

  return <View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingVertical: 4 }}>
      <Canvas style={{ width: 20, height: 20 }} draw={ctx => {
        ctx.strokeStyle = muted();
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke(clock);
      }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: ink(), fontSize: 14, numberOfLines: 2 }}>{p.routine().title}</Text>
        <Text style={{ color: muted(), fontSize: 12 }}>{schedule(p.routine())}</Text>
      </View>
      <Switch testID={`routine-switch-${p.routine().id}`} accessibilityLabel={`${p.routine().enabled ? "暂停" : "启用"} ${p.routine().title}`}
        checked={p.routine().enabled} disabled={saving()} onChange={e => { void toggle(e.checked); }}
        hitSlop={6} style={{ padding: 2, borderRadius: 12 }} focusVisibleStyle={{ borderWidth: 1, borderColor: accent() }}
        trackStyle={{ width: 34, height: 20, borderRadius: 10, backgroundColor: p.routine().enabled ? "#345fce" : dark() ? "#63666d" : "#cfd2d2" }}
        thumbStyle={{ position: "absolute", top: 2, left: p.routine().enabled ? 16 : 2, width: 16, height: 16, borderRadius: 8, backgroundColor: "#ffffff" }} />
    </View>
    <If when={error()}><Text style={{ fontSize: 12, color: dark() ? "#f1aca6" : "#a94136" }}>{error()}</Text></If>
  </View>;
}
