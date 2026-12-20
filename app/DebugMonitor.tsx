import { t } from "./i18n";
import { cleanup, computed, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import type { Personal } from "personal/native";
import { c, dark, row } from "./palette";
import { engineSummary } from "./AgentEngineEditor";
import { Note, SettingButton } from "./SettingsControls";
import { clockTime, timestamp } from "./sidebar-dates";
import { filterEvents, isError, taskTree, type DebugEvent } from "./debug-data";

export type { DebugEvent } from "./debug-data";
type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
const tabs = ["时间线", "通信", "工具", "异常", "任务树", "当前状态"];
const englishTabs: Record<string, string> = {
  时间线: "Timeline", 通信: "Communication", 工具: "Tools", 异常: "Errors", 任务树: "Task tree", 当前状态: "Status",
};
const kinds: Record<string, [string, string]> = { message: ["消息", "Message"], task: ["任务", "Task"], tool: ["工具", "Tool"], approval: ["审批", "Approval"], agent: ["助手", "Agent"] };
const statuses: Record<string, [string, string]> = {
  queued: ["已排队", "Queued"], sending: ["发送中", "Sending"], sent: ["已发送", "Sent"], running: ["执行中", "Running"], started: ["已开始", "Started"],
  failed: ["失败", "Failed"], completed: ["已完成", "Completed"], approval: ["等待确认", "Awaiting approval"], pending: ["待处理", "Pending"], review: ["待检查", "Review"],
  accept: ["已允许", "Allowed"], decline: ["已拒绝", "Declined"], expired: ["已过期", "Expired"],
  idle: ["空闲", "Idle"], interrupted: ["已中断", "Interrupted"], cancelled: ["已取消", "Canceled"], waiting: ["等待中", "Waiting"], error: ["异常", "Error"],
};
const label = (value: string, map = statuses) => map[value] ? t(...map[value]) : value;
function eventTime(at: string) {
  const time = timestamp(at);
  return time === undefined ? at : clockTime(time) + ":" + String(new Date(time).getSeconds()).padStart(2, "0");
}

export function DebugMonitor(p: {
  snapshot: () => Snapshot | null;
  events: () => DebugEvent[];
  clear: () => void;
}) {
  const tab = signal(tabs[0]), query = signal(""), limit = signal(60);
  const selected = signal<number | null>(null);
  const frozen = signal<DebugEvent[] | null>(null);
  const replaying = signal(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  function stopReplay() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    replaying.set(false);
  }
  cleanup(stopReplay);
  function replay() {
    const history = p.events().slice(-30);
    if (!history.length) return;
    selected.set(null);
    frozen.set(history.slice(0, 1));
    replaying.set(true);
    let cursor = 1;
    timer = setInterval(() => {
      frozen.set(history.slice(0, ++cursor));
      if (cursor >= history.length) stopReplay();
    }, 500);
  }
  const names = computed(() => new Map(p.snapshot()?.agents.map(agent => [agent.id, agent.name])));
  const name = (id: string) => names().get(id) || id;
  const route = (from: string, to: string) => [name(from), name(to)].filter(Boolean).join(" → ");
  const currentEngine = computed(() => {
    const settings = p.snapshot()?.settings;
    return settings ? engineSummary(settings) : "";
  });
  const tree = computed(() => taskTree(p.snapshot()?.tasks ?? []));
  const events = computed(() => filterEvents(frozen() ?? p.events(), tab(), query(), name));
  const switchTo = (next: string) => {
    if (replaying()) { stopReplay(); frozen.set(null); }
    tab.set(next);
    selected.set(null);
    limit.set(60);
  };
  return <View style={{ gap: 12 }}>
    <View style={{ ...row, gap: 2, flexWrap: "wrap" }}>
      <Each of={tabs}>{item => <SettingButton label={t(item(), englishTabs[item()])} selected={tab() === item()}
        onPress={() => switchTo(item())} />}</Each>
    </View>
    <If when={tab() === "当前状态"}>
      <Note text={`${t("全局会话    执行中", "Sessions    Running")} ${p.snapshot()?.runningSessionCount ?? 0}    ${t("排队", "Queued")} ${p.snapshot()?.queuedSessionCount ?? 0}    ${t("待确认", "Pending")} ${p.snapshot()?.approvalSessionCount ?? 0}`} />
      <Each of={p.snapshot()?.agents ?? []} key={a => a.id}>{agent => <View selectable style={{ gap: 5, paddingVertical: 10, borderBottomWidth: 1, borderColor: c.line }}>
        <View style={row}>
          <Text style={{ flex: 1, fontSize: 14, fontWeight: "600", color: c.text }}>{agent().name}</Text>
          <Text style={{ fontSize: 13, color: c.muted }}>{label(agent().status)}</Text>
        </View>
        <Text style={{ fontSize: 12, color: c.muted }}>{agent().kernel} · {agent().id}</Text>
        <If when={agent().id === p.snapshot()?.selectedAgentId}>
          <Text style={{ color: c.text, fontSize: 12 }}>{t("当前助手", "Current agent")} · {currentEngine()} · {p.snapshot()?.effectivePermissionMode}</Text>
        </If>
      </View>}</Each>
    </If>
    <If when={tab() === "任务树"}>
      <Note text={tree().length ? t("当前助手可见的任务 · 点击任务筛选关联事件", "Tasks visible to this agent · Select one to filter events") : t("当前助手暂无可见任务", "No tasks visible to this agent")} />
      <Each of={tree()} key={n => n.task.id}>{node => <Button accessibilityLabel={`${t("查看任务事件", "View task events")} ${node().task.id}`}
        onPress={() => { query.set(node().task.id); switchTo("时间线"); }}
        hoverStyle={{ backgroundColor: c.bubble }}
        style={{ marginLeft: Math.min(node().depth, 8) * 14, padding: 9, gap: 5, borderLeftWidth: 2, borderColor: node().depth ? c.line : c.accent }}>
        <View style={row}>
          <Text style={{ color: c.text, fontSize: 14, flex: 1 }}>{route(node().task.requesterId, node().task.assigneeId)}</Text>
          <Text style={{ color: c.muted, fontSize: 12 }}>{label(node().task.status)}</Text>
        </View>
        <Text style={{ color: c.muted, fontFamily: "Menlo", fontSize: 11 }}>#{node().task.id} · {t(`第 ${node().task.revision} 轮`, `Round ${node().task.revision}`)}</Text>
      </Button>}</Each>
    </If>
    <If when={tab() !== "任务树" && tab() !== "当前状态"}>
      <View style={{ ...row, flexWrap: "wrap", gap: 4 }}>
        <Input testID="debug-filter" accessibilityLabel={t("筛选事件", "Filter events")} value={query()} placeholder={t("助手、任务 ID、类型或状态", "Agent, task ID, type or status")}
          onChange={e => { query.set(e.value); limit.set(60); }}
          style={{ flex: 1, minWidth: 152, height: 32, paddingHorizontal: 10, borderRadius: 8, backgroundColor: c.bubble, fontSize: 13, color: c.text }} />
        <If when={!!query()}><SettingButton label={t("重置", "Reset")} onPress={() => query.set("")} /></If>
        <SettingButton id="debug-pause" label={frozen() ? t("恢复实时", "Resume live") : t("暂停", "Pause")} selected={!!frozen()}
          onPress={() => { stopReplay(); frozen.set(frozen() ? null : p.events().slice()); }} />
        <If when={tab() === "时间线" && !query()}>
          <SettingButton label={replaying() ? t("停止回放", "Stop replay") : t("回放最近事件", "Replay recent events")} disabled={!p.events().length}
            onPress={() => { if (replaying()) stopReplay(); else replay(); }} />
        </If>
        <SettingButton label={t("清空记录", "Clear log")} onPress={() => { stopReplay(); selected.set(null); frozen.set(null); p.clear(); }} />
      </View>
      <Note text={`${events().length} ${t("条事件", "events")} · ${replaying() ? t("按顺序回放最近 30 条，仅显示，不执行操作", "Replaying up to 30 recent events in order. No actions are executed.") : frozen() ? t("已暂停显示，后台继续记录", "Display paused. Recording continues.") : t("最新事件在前", "Newest first")}`} />
      <If when={!events().length}><Note text={query() ? t("没有匹配的事件", "No matching events") : tab() === "通信" ? t("尚未记录到助手间的通信或委派", "No messages or delegations between agents yet") : t("暂无相关事件", "No events yet")} /></If>
      <View>
        <Each of={events().slice(0, limit())} key={e => e.id}>{event => <View style={{ borderBottomWidth: 1, borderColor: c.line }}>
          <Button testID={`debug-event-${event().id}`} accessibilityLabel={`${t("事件", "Event")} ${event().id} · ${event().kind} · ${event().status}`}
            onPress={() => selected.set(selected() === event().id ? null : event().id)}
            hoverStyle={{ backgroundColor: c.bubble }} style={{ gap: 5, paddingVertical: 10, paddingHorizontal: 6 }}>
            <View style={row}>
              <Text style={{ fontFamily: "Menlo", fontSize: 11, color: c.muted }}>{eventTime(event().at)}</Text>
              <Text style={{ fontSize: 12, color: c.muted }}>{label(event().kind, kinds)}</Text>
              <Text style={{ flex: 1, minWidth: 0, fontSize: 13, color: c.text, numberOfLines: 1 }}>{route(event().from, event().to)}</Text>
              <Text style={{ fontSize: 12, color: isError(event()) ? (dark() ? "#ff998b" : "#af4338") : c.text }}>{label(event().status)}</Text>
            </View>
            <If when={!!event().detail}><Text style={{ fontSize: 12, color: c.muted, numberOfLines: 1 }}>{event().detail}</Text></If>
          </Button>
          <If when={selected() === event().id}>
            <View selectable style={{ backgroundColor: c.bubble, padding: 12, borderRadius: 8, marginBottom: 8 }}>
              <Text style={{ fontFamily: "Menlo", fontSize: 11, color: c.text, lineHeight: 17 }}>{JSON.stringify(event(), null, 2)}</Text>
            </View>
          </If>
        </View>}</Each>
      </View>
      <If when={events().length > limit()}><SettingButton label={t("显示更多事件", "Show more events")} onPress={() => limit.set(limit() + 60)} /></If>
    </If>
  </View>;
}
