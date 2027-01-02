import { t, localizeError } from "./i18n";
import { Canvas, Scroll, computed, Path2D, signal, Text, View } from "nsh";
import { Button, Dialog, Input, Switch } from "nsh/base";
import type { Jelli } from "jelli/native";
import { c, dark, profile, row } from "./palette";
import { dayLabel, clockTime } from "./sidebar-dates";

type Snapshot = Awaited<ReturnType<typeof Jelli.snapshot>>;
type Routine = Snapshot["routines"][number];
const clock = new Path2D("M10 3a7 7 0 1 0 .01 0 M10 6.5V10H6.5");
const weekdays = ["", "一", "二", "三", "四", "五", "六", "日"];
const muted = () => dark() ? "#b5b2bc" : profile.muted;
const listText = () => ({ fontSize: 13.1, lineHeight: 18, fontFamily: "PingFang SC", fontWeight: "300" as const, color: dark() ? muted() : "#666666" });
const ended = (r: Routine) => ["completed", "cancelled"].includes(r.state);

function displayTime(time: string) {
  const hour = Number(time.slice(0, 2));
  const clock = `${hour % 12 || 12}:${time.slice(3, 5)}`;
  return t(`${hour < 12 ? "上午" : "下午"} ${clock}`, `${clock} ${hour < 12 ? "AM" : "PM"}`);
}

function schedule(r: Routine) {
  if (r.state === "queued") return t("排队中", "Queued");
  if (!r.enabled) return t("已暂停", "Paused");
  if (r.frequency === "once") {
    const at = Date.parse(r.nextAt);
    const day = t(dayLabel(at).replace(/ /g, ""), dayLabel(at));
    return `${day} ${displayTime(clockTime(at))} · ${t("仅一次", "Once")}`;
  }
  const time = displayTime(r.time);
  return `${repeatDays(r)} ${t(`${time} 左右`, `around ${time}`)}`;
}

function repeatDays(r: Routine) {
  return r.frequency === "daily" ? t("每天", "Daily") : r.weekdays.join(",") === "1,2,3,4,5" ? t("工作日", "Weekdays")
    : t("每周" + r.weekdays.map(d => weekdays[d]).join("、"),
      r.weekdays.map(d => ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][d]).join(", "));
}

function historyLine(value: string) {
  const [seconds, detail] = value.split(" · ");
  const time = Number(seconds) * 1000;
  const status = detail.trim().split(" ")[0];
  const labels: Record<string,string> = { queued: t("排队中", "Queued"), skipped: t("已跳过", "Skipped"), sending: t("执行中", "Running"), failed: t("失败", "Failed"), interrupted: t("已中断", "Interrupted"), sent: t("已送达", "Delivered"), cancelled: t("已取消", "Canceled") };
  return `${dayLabel(time)} ${clockTime(time)} · ${detail.replace(status, labels[status] ?? status)}`;
}

function Link(p: { label: string; press: () => void; danger?: boolean }) {
  return <Button accessibilityLabel={p.label} onPress={p.press} hoverStyle={{ backgroundColor: c.bubble }}
    style={{ ...row, gap: 5, borderRadius: 8, paddingHorizontal: 4, paddingVertical: 5 }}>
    <If when={p.danger}><Canvas style={{ width: 14, height: 14 }} draw={ctx => {
      ctx.strokeStyle = "#d43841"; ctx.lineWidth = 1.15; ctx.stroke(new Path2D("M1 3h12M5 3V1h4v2M3 3v10h8V3M6 5v6M8 5v6"));
    }} /></If>
    <Text style={{ fontSize: p.danger ? 14 : 13, color: p.danger ? "#d43841" : muted() }}>{p.label}</Text>
  </Button>;
}

type Size = { width: number; height: number };

export function RoutinesSection(p: { client: typeof Jelli; viewport: Size; snapshot: () => Snapshot | null; refresh: () => Promise<void> }) {
  const expanded = signal(false), selected = signal("");
  const routines = computed(() => (p.snapshot()?.routines ?? [])
    .filter(r => !ended(r))
    .sort((a,b) => Number(b.enabled) - Number(a.enabled) || Date.parse(a.nextAt) - Date.parse(b.nextAt)));
  const visible = () => expanded() || selected() ? routines() : routines().slice(0, 5);
  function select(id: string) { selected.set(selected() === id ? "" : id); }
  return <View testID="routines-section">
    <If when={routines().length} else={
      <View testID="routines-empty" style={{ paddingVertical: 10 }}>
        <Text style={{ fontSize: 14, lineHeight: 21, textAlign: "center", color: dark() ? "#b5b5b5" : "#777777" }}>
          {t("你可以在聊天里安排定时任务，\n然后在这里查看和管理。", "Schedule tasks in chat,\nthen manage them here.")}
        </Text>
      </View>
    }>
      <View style={{ backgroundColor: c.card, borderRadius: 12, borderWidth: 0.5, borderColor: dark() ? c.line : "#ececec", paddingVertical: 4, paddingLeft: 5, paddingRight: 10 }}>
        <Each of={visible()} key={r => r.id}>{r => <RoutineRow client={p.client} viewport={p.viewport} routine={r} refresh={p.refresh}
          open={selected() === r().id} select={() => select(r().id)} />}</Each>
        <If when={routines().length > 5}>
          <View style={{ alignItems: "center", paddingTop: 4 }}><Link label={expanded() ? t("收起", "Show less") : t("查看更多", "Show more")} press={() => expanded.set(!expanded())} /></View>
        </If>
      </View>
    </If>
  </View>;
}

function RoutineRow(p: { client: typeof Jelli; viewport: Size; routine: () => Routine; refresh: () => Promise<void>; open: boolean; select: () => void }) {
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
    } catch (e) { error.set(String(e)); }
    finally { saving.set(false); }
  }
  const more = signal(false);
  function select() {
    more.set(false); editing.set(false);
    version.set(0); confirm.set(false); error.set(""); p.select();
  }
  const once = () => r().frequency === "once";
  const width = () => Math.min(440, p.viewport.width - 32);
  const height = () => Math.min(p.viewport.height - 32, editing() || more() ? 560 : version() ? 382 : 324);
  const active = () => !ended(r()) && r().enabled;
  const label = () => ({ fontSize: 13, color: muted() });
  const value = () => ({ fontSize: 15, lineHeight: 22, color: c.text });
  return <View>
    <View hoverStyle={{ backgroundColor: c.bubble }} style={{ ...row, gap: 6, minHeight: 48, borderRadius: 10 }}>
      <Button testID={`schedule-${r().id}`} accessibilityLabel={t("查看定时任务 ", "View schedule ") + r().title} onPress={select}
        focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
        style={{ ...row, gap: 8, flex: 1, minHeight: 48, borderRadius: 10, paddingHorizontal: 6 }}>
        <Canvas style={{ width: 20, height: 20 }} draw={ctx => {
          ctx.strokeStyle = dark() ? muted() : "#949494"; ctx.lineWidth = 1.25; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke(clock);
        }} />
        <View style={{ flex: 1 }}>
          <Text style={{ ...listText(), color: profile.text, numberOfLines: 1 }}>{r().title}</Text>
          <Text style={{ ...listText(), numberOfLines: 1 }}>{schedule(r())}</Text>
        </View>
      </Button>
      <If when={!ended(r())}>
        <Switch testID={`routine-switch-${r().id}`} accessibilityLabel={`${r().state === "queued" ? t("排队中", "Queued") : r().enabled ? t("暂停", "Pause") : t("启用", "Enable")} ${r().title}`}
          checked={r().enabled} disabled={saving() || r().state === "queued"} onChange={e => { void save("toggle", String(e.checked), r().version); }}
          hitSlop={5} style={{ padding: 2, borderRadius: 12 }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
          trackStyle={{ width: 32, height: 20, borderRadius: 10, borderWidth: 0.5, borderColor: r().enabled ? "#187ff8" : dark() ? "#63666d" : "#dddddd", backgroundColor: r().enabled ? "#187ff8" : dark() ? "#63666d" : "#ededed" }}
          thumbStyle={{ position: "absolute", top: 1.5, left: r().enabled ? 13.5 : 1.5, width: 16, height: 16, borderRadius: 8, backgroundColor: "#ffffff", boxShadow: "0 0.5px 1.6px rgba(0,0,0,0.12)" }} />
      </If>
    </View>
    <If when={p.open}>
      <Dialog testID="routine-detail" accessibilityLabel={t("定时任务详情", "Schedule details")} onOpenChange={e => { if (!e.open) select(); }}
        backdropStyle={{ backgroundColor: "#00000080" }}
        style={{ position: "absolute", top: (p.viewport.height - height()) / 2, left: (p.viewport.width - width()) / 2,
          width: width(), height: height(), backgroundColor: c.card, borderRadius: 22, padding: 16, gap: 14 }}>
        <View style={{ ...row, alignItems: "flex-start", justifyContent: "space-between" }}>
          <View style={{ flex: 1, gap: 6 }}>
            <Text style={{ fontSize: 14, fontWeight: "600", color: c.text, numberOfLines: 2 }}>{r().title}</Text>
            <Text style={{ fontSize: 13, color: muted() }}>{active() ? t("已启用", "Active") : schedule(r())}</Text>
          </View>
          <Button accessibilityLabel={t("关闭详情", "Close details")} onPress={select} style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center" }}>
            <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
              ctx.strokeStyle = muted(); ctx.lineWidth = 1.4; ctx.stroke(new Path2D("M3 3L13 13M13 3L3 13"));
            }} />
          </Button>
        </View>
        <Scroll style={{ flex: 1, marginRight: -16 }} contentStyle={{ paddingRight: 16, gap: 14 }}>
          <View style={{ gap: 5 }}>
            <Text style={label()}>{t("执行计划", "Runs")}</Text>
            <Text style={value()}>{once() ? t("仅一次", "Once") : repeatDays(r()) + " " + displayTime(r().time)}</Text>
          </View>
          <If when={(active() || (once() && r().state === "paused")) && !!r().nextAt}><View style={{ gap: 5 }}>
            <Text style={label()}>{active() ? t("下次执行", "Next run") : t("原定时间", "Original time")}</Text>
            <Text style={value()}>{r().nextAt.slice(0, 16).replace("T", " ") + " · " + r().timezone}</Text>
          </View></If>
          <View style={{ gap: 5 }}>
            <View style={{ ...row, justifyContent: "space-between" }}>
              <Text style={label()}>{t("任务指令", "Instructions")}</Text>
              <If when={more() && !ended(r()) && r().state !== "queued" && !version()}><Link label={t("编辑指令", "Edit")} press={() => {
                confirm.set(false); draft.set(r().prompt); editing.set(true); version.set(r().version);
              }} /></If>
            </View>
            <If when={editing()} else={<View>
            <If when={more()} else={<Button accessibilityLabel={t("查看任务指令", "View instructions")} onPress={() => more.set(true)}>
              <Text style={{ ...value(), numberOfLines: 1 }}>{r().prompt}</Text>
            </Button>}>
              <Text testID="routine-full-prompt" style={value()}>{r().prompt}</Text>
            </If>
            <Button accessibilityLabel={more() ? t("收起指令", "Collapse instructions") : t("显示更多", "Show more")} onPress={() => more.set(!more())} style={{ alignSelf: "flex-start", paddingVertical: 4 }}>
              <Text style={{ color: muted(), fontSize: 13 }}>{more() ? t("收起", "Show less") : t("显示更多", "Show more")}</Text>
            </Button>
            </View>}>
              <Input multiline testID="schedule-prompt" accessibilityLabel={t("任务指令内容", "Task instructions")} value={draft()} onChange={e => draft.set(e.value)}
                style={{ height: 126, backgroundColor: dark() ? "#1c1c20" : "#dcdee2", color: c.text, borderRadius: 8, fontSize: 15, padding: 8 }} />
            </If>
          </View>
          <If when={more()}>
            <View style={{ gap: 5 }}>
              <Text style={label()}>{t("执行方式", "Run mode")}</Text>
              <Text style={value()}>{r().mode === "standalone" ? t("独立执行，结果发回本对话", "Run separately and send results here") : t("在本对话执行，忙时排队", "Run in this chat and queue if busy")}</Text>
            </View>
            <View style={{ gap: 5 }}>
              <Text style={label()}>{t("原始需求", "Original request")}</Text>
              <Text style={value()}>{r().originalRequest}</Text>
            </View>
            <If when={!!r().lastResult}><View style={{ gap: 5 }}>
              <Text style={label()}>{t("最近结果", "Latest result")}</Text>
              <Text style={value()}>{r().lastResult}</Text>
            </View></If>
            <If when={r().history.length > 0}><Text style={label()}>{t("执行记录", "Run history")}</Text></If>
            <Each of={r().history} key={line => line}>{line => <Text style={value()}>{historyLine(line())}</Text>}</Each>
          </If>
        </Scroll>
        <If when={!ended(r())}>
          <If when={version() > 0} else={<View style={{ ...row, flexWrap: "wrap", justifyContent: "space-between" }}>
            <Link label={confirm() ? t("确认取消", "Confirm") : t("取消任务", "Cancel task")} danger press={() => confirm() ? void save("cancel", "", r().version) : confirm.set(true)} />
            <View style={row}>
              <If when={r().state !== "queued"}><Action icon={r().enabled ? "pause" : "resume"} label={r().enabled ? t("暂停", "Pause") : t("恢复", "Resume")} press={() => void save("toggle", String(!r().enabled), r().version)} /></If>
              <If when={r().state !== "queued"}><Action icon="edit" label={t("修改时间", "Edit time")} press={() => { confirm.set(false); draft.set(once() ? r().nextAt.slice(0, 16).replace("T", " ") : r().time); version.set(r().version); }} /></If>
            </View>
          </View>}>
            <If when={!editing()}><Input testID="schedule-time" accessibilityLabel={t("任务时间", "Time")} value={draft()} onChange={e => draft.set(e.value)}
              style={{ height: 32, backgroundColor: c.bubble, color: c.text, borderRadius: 8, fontSize: 15, paddingHorizontal: 7 }} /></If>
            <View style={row}><Action icon="save" label={editing() ? t("保存指令", "Save instructions") : t("保存时间", "Save time")} press={() => void save(editing() ? "prompt" : once() ? "reschedule" : "edit", draft(), version())} /><Link label={t("放弃修改", "Discard")} press={() => { editing.set(false); version.set(0); }} /></View>
          </If>
        </If>
        <If when={error()}><Text style={{ color: "#ce5145", fontSize: 12 }}>{t("未能更改例行任务：", "Could not update schedule: ") + localizeError(error())}</Text></If>
      </Dialog>
    </If>
    <If when={!p.open && error()}><Text style={{ color: "#ce5145", fontSize: 12, padding: 6 }}>{t("未能更改例行任务：", "Could not update schedule: ") + localizeError(error())}</Text></If>
  </View>;
}

function Action(p: { icon: "pause" | "resume" | "edit" | "save"; label: string; press: () => void }) {
  return <Button accessibilityLabel={p.label} onPress={p.press} hoverStyle={{ backgroundColor: c.line }}
    style={{ ...row, gap: 5, backgroundColor: dark() ? c.bubble : "#f2f2f2", borderRadius: 16, paddingHorizontal: 12, height: 32 }}>
    <Canvas style={{ width: 14, height: 14 }} draw={ctx => {
      ctx.strokeStyle = c.text; ctx.lineWidth = 1.25; ctx.lineJoin = "round"; ctx.lineCap = "round";
      ctx.stroke(new Path2D(p.icon === "pause" ? "M4 2v10M10 2v10" : p.icon === "resume" ? "M3 2l9 5-9 5Z" : p.icon === "save" ? "M2 7l3 3 7-7" : "M2 12V8l7-7 4 4-7 7ZM8 2l4 4"));
    }} />
    <Text style={{ fontSize: 14, color: c.text }}>{p.label}</Text>
  </Button>;
}
