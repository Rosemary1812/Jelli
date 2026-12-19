import { t, localizeError } from "./i18n";
import { computed, Scroll, signal, Text, View } from "nsh";
import type { Personal } from "personal/native";
import { c, row } from "./palette";
import { kernelLabels } from "./engine-labels";
import { Note, SettingButton } from "./SettingsControls";

type Entry = Awaited<ReturnType<typeof Personal.localUsage>>[number];
const periods = () => [{ days: 1, label: t("今天", "Today") }, { days: 7, label: t("近 7 天", "Last 7 days") }, { days: 30, label: t("近 30 天", "Last 30 days") }, { days: 0, label: t("全部时间", "All time") }];
const counters = () => [{ key: "input", label: t("输入", "Input") }, { key: "output", label: t("输出", "Output") }, { key: "total", label: t("合计", "Total") }] as const;
function timeOf(at: string) {
  return /^\d+$/.test(at) ? Number(at) * 1000 : Date.parse(at);
}
function timeLabel(at: string) {
  const time = timeOf(at);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : t("时间未知", "Unknown time");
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
  if (!reported.length) return t("未知", "Unknown");
  const value = reported.reduce((sum, count) => sum + count, 0n).toString();
  return reported.length < records.length ? t(`${value}（部分）`, `${value} (partial)`) : value;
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
    <View style={row}><View style={{ flex: 1 }}><Note text={t("Token 数来自引擎上报。部分统计仅累加已知值。", "Engines report token counts. Partial totals include only known values.")} /></View>
      <SettingButton label={t("刷新用量", "Refresh")} disabled={loading()} onPress={() => { void read(); }} /></View>
    <View style={{ ...row, flexWrap: "wrap" }}><Each of={periods()}>{period => <SettingButton label={period().label} selected={days() === period().days}
      onPress={() => { days.set(period().days); limit.set(20); }} />}</Each></View>
    <View style={{ ...row, flexWrap: "wrap" }}><SettingButton label={t("所有引擎", "All engines")} selected={selected() === null} onPress={() => { selected.set(null); limit.set(20); }} />
      <Each of={engines()}>{engine => <SettingButton label={display(engine())} selected={selected() === engine()} onPress={() => { selected.set(engine()); limit.set(20); }} />}</Each></View>
    <If when={error()}><Note error text={localizeError(error())} /></If>
    <If when={!error() && !loading()}><View style={{ ...row, paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line }}>
      <Each of={[...counters()]}>{metric => <View style={{ flex: 1, gap: 5 }}><Text style={{ fontSize: 12, color: c.muted }}>{metric().label}</Text>
        <Text style={{ fontSize: 16, fontWeight: "600", color: c.text }}>{summary(filtered(), metric().key)}</Text></View>}</Each></View>
      <If when={!filtered().length}><Note text={t("所选范围内没有用量记录。", "No usage records for this selection.")} /></If>
      <Each of={filtered().slice(0, limit())}>{entry => <View style={{ paddingVertical: 5, gap: 3 }}>
        <Text style={{ fontSize: 13, fontWeight: "600", color: c.text }}>{display(entry().engine)} · {timeLabel(entry().at)}</Text>
        <If when={entry().scope !== "turn" && counters().some(metric => entry()[metric.key] !== "")}><Note text={t("上报范围未确认，未计入合计。", "Reporting scope unknown. Excluded from totals.")} /></If>
        <Note text={counters().map(metric => `${metric.label} ${entry()[metric.key] || t("未知", "Unknown")}`).join("    ")} /></View>}</Each>
      <If when={filtered().length > limit()}><SettingButton label={t("显示更多记录", "Show more")} onPress={() => limit.set(limit() + 20)} /></If>
    </If>
    <If when={loading()}><Note text={t("正在读取用量…", "Loading usage…")} /></If>
  </Scroll>;
}
