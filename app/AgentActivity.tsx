import { colorScheme, computed, Scroll, Text, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import type { Personal } from "personal/native";
import { activityGroups } from "./activity-data";
import { clockTime } from "./sidebar-dates";

type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
type Colors = { muted: string; accent: string; text: string; line: string; bubble: string };

function statusColor(status: string, colors: Colors) {
  const dark = colorScheme() === "dark";
  switch (status) {
    case "approval": return dark ? "#e9aa64" : "#995a1d";
    case "running":
    case "starting": return dark ? "#8daaff" : "#345fce";
    case "completed": return dark ? "#91baaa" : "#477263";
    case "failed":
    case "error":
    case "unknown": return dark ? "#e89c90" : "#a4463c";
    default: return colors.muted;
  }
}

export function AgentActivity(p: {
  state: () => Snapshot | null;
  colors: Colors;
  statusLabel: (status: string) => string;
  onTask: (id: string) => void;
  onApproval: () => void;
  /** The routines feature supplies the selected agent's controls here. */
  routines?: JSX.Element;
}) {
  const groups = computed(() => {
    const state = p.state();
    return state ? activityGroups(state) : [];
  });
  return <Scroll testID="agent-activity" style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 24, paddingVertical: 18, gap: 18 }}>
    {p.routines}
    <If when={!groups().length}><Text style={{ fontSize: 14, color: p.colors.muted }}>暂无活动</Text></If>
    <Each of={groups()} key={g => g.heading}>{group => <View style={{ gap: 4 }}>
      <Text style={{ fontSize: 14, fontWeight: "600", color: p.colors.muted }}>{group().heading}</Text>
      <Each of={group().entries} key={entry => entry.id}>{entry => <Button
        testID={`activity-${entry().kind}-${entry().id}`} accessibilityLabel={entry().title}
        onPress={() => entry().kind === "task" ? p.onTask(entry().id) : p.onApproval()}
        hoverStyle={{ backgroundColor: p.colors.bubble }} focusVisibleStyle={{ borderWidth: 2, borderColor: p.colors.accent }}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingLeft: 5, paddingTop: 12 }}>
        <View style={{ width: 8, height: 8, marginTop: 5, borderRadius: 4, backgroundColor: statusColor(entry().status, p.colors) }} />
        <View style={{ flex: 1, minWidth: 0, paddingBottom: 11, paddingRight: 3, gap: 5, borderBottomWidth: 1, borderColor: p.colors.line }}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <Text style={{ flex: 1, fontSize: 15, fontWeight: "500", color: p.colors.text, numberOfLines: 1 }}>{entry().title}</Text>
            <If when={entry().time !== undefined}><Text style={{ fontSize: 12, color: p.colors.muted }}>{clockTime(entry().time ?? 0)}</Text></If>
          </View>
          <Text style={{ fontSize: 12, color: statusColor(entry().status, p.colors) }}>{entry().status === "running" ? "进行中" : p.statusLabel(entry().status)}</Text>
        </View>
      </Button>}</Each>
    </View>}</Each>
  </Scroll>;
}
