import { computed, Scroll, signal, Text, View } from "nsh";
import type { Personal } from "personal/native";
import { c, row } from "./palette";
import { kernelLabels } from "./engine-labels";
import { Note, SettingButton } from "./SettingsControls";

type Entry = Awaited<ReturnType<typeof Personal.localUsage>>[number];
const periods = [{ days: 1, label: "今天" }, { days: 7, label: "近 7 天" }, { days: 30, label: "近 30 天" }, { days: 0, label: "全部时间" }];
const counters = [{ key: "input", label: "输入" }, { key: "output", label: "输出" }, { key: "total", label: "合计" }] as const;
function timeOf(at: string) {
  return /^\d+$/.test(at) ? Number(at) * 1000 : Date.parse(at);
}
function timeLabel(at: string) {
  const time = timeOf(at);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : "时间未知";
}
function firstDay(days: number) {
  if (!days) return 0;
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - days + 1);
  return date.getTime();
}
function summary(records: Entry[], key: "input" | "output" | "total") {
  const reported = records.flatMap(entry => entry.scope !== "turn" || entry[key] === "" ? [] : [BigInt(entry[key])]);
  if (!reported.length) return "未知";
  const value = reported.reduce((sum, count) => sum + count, 0n).toString();
  return reported.length < records.length ? `${value}（部分）` : value;
}

export function LocalUsage(p: { client: typeof Personal; }) {
  const entries = signal<Entry[]>([]), loading = signal(false), error = signal("");
  const days = signal(7), selected = signal<string | null>(null), limit = signal(20);
  const engines = computed(() => [...new Set(entries().map(entry => entry.engine))].sort());
  const filtered = computed(() => {
    const start = firstDay(days());
    return entries().filter(entry => (!days() || timeOf(entry.at) >= start) && (selected() === null || selected() === entry.engine));
  });
  const display = (engine: string) => kernelLabels[engine] ?? engine;
  async function read() {
    if (loading()) return;
    loading.set(true); error.set("");
    try { entries.set((await p.client.localUsage()).sort((a, b) => (timeOf(b.at) || 0) - (timeOf(a.at) || 0))); }
    catch (e) { error.set(String(e)); }
    finally { loading.set(false); }
  }
  void read();
  return <Scroll style={{ flex: 1 }} contentStyle={{ gap: 12 }}>
    <View style={row}><View style={{ flex: 1 }}><Note text="Token 数来自引擎上报。部分统计仅累加已知值。" /></View>
      <SettingButton label="刷新用量" disabled={loading()} onPress={() => { void read(); }} /></View>
    <View style={{ ...row, flexWrap: "wrap" }}><Each of={periods}>{period => <SettingButton label={period().label} selected={days() === period().days}
      onPress={() => { days.set(period().days); limit.set(20); }} />}</Each></View>
    <View style={{ ...row, flexWrap: "wrap" }}><SettingButton label="所有引擎" selected={selected() === null} onPress={() => { selected.set(null); limit.set(20); }} />
      <Each of={engines()}>{engine => <SettingButton label={display(engine())} selected={selected() === engine()} onPress={() => { selected.set(engine()); limit.set(20); }} />}</Each></View>
    <If when={error()}><Note error text={error()} /></If>
    <If when={!error() && !loading()}><View style={{ ...row, paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line }}>
      <Each of={[...counters]}>{metric => <View style={{ flex: 1, gap: 5 }}><Text style={{ fontSize: 12, color: c.muted }}>{metric().label}</Text>
        <Text style={{ fontSize: 16, fontWeight: "600", color: c.text }}>{summary(filtered(), metric().key)}</Text></View>}</Each></View>
      <If when={!filtered().length}><Note text="所选范围内没有用量记录。" /></If>
      <Each of={filtered().slice(0, limit())}>{entry => <View style={{ paddingVertical: 5, gap: 3 }}>
        <Text style={{ fontSize: 13, fontWeight: "600", color: c.text }}>{display(entry().engine)} · {timeLabel(entry().at)}</Text>
        <If when={entry().scope !== "turn" && counters.some(metric => entry()[metric.key] !== "")}><Note text="上报范围未确认，未计入合计。" /></If>
        <Note text={counters.map(metric => `${metric.label} ${entry()[metric.key] || "未知"}`).join("    ")} /></View>}</Each>
      <If when={filtered().length > limit()}><SettingButton label="显示更多记录" onPress={() => limit.set(limit() + 20)} /></If>
    </If>
    <If when={loading()}><Note text="正在读取用量…" /></If>
  </Scroll>;
}
