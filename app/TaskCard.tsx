import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { c, row } from "./palette";

type CardAction = { id: string; label: string; press: () => void; disabled?: boolean };

export function TaskCard(p: {
  id: string; title: string; agent: string; status: string;
  openTask: () => void; openAgent: () => void;
  actions: CardAction[]; error?: string;
}) {
  return <View testID={`task-card-${p.id}`} style={{ alignSelf: "flex-start", maxWidth: "92%", minWidth: 180, marginTop: 6, padding: 12, gap: 6, borderRadius: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.card }}>
    <Button accessibilityLabel={`查看事项 · ${p.title}`} onPress={p.openTask}>
      <Text style={{ fontSize: 14, fontWeight: "600", color: c.text }}>{p.title} ›</Text>
    </Button>
    <View style={row}>
      <Button accessibilityLabel={`打开 ${p.agent}`} onPress={p.openAgent}>
        <Text style={{ fontSize: 12, color: c.muted }}>{p.agent}</Text>
      </Button>
      <Text style={{ fontSize: 12, color: c.muted }}>· {p.status}</Text>
    </View>
    <Each of={p.actions} key={a => a.id}>{action =>
      <Button accessibilityLabel={action().label} onPress={() => action().press()} disabled={action().disabled}
        hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderColor: c.accent, borderWidth: 2 }}
        style={{ paddingHorizontal: 12, paddingVertical: 7, justifyContent: "center", alignItems: "center", borderRadius: 16, opacity: action().disabled ? 0.35 : 1 }}>
        <Text style={{ fontSize: 13, color: c.muted }}>{action().label}</Text>
      </Button>
    }</Each>
    <If when={p.error}><Text style={{ color: c.muted, fontSize: 12 }}>{p.error}</Text></If>
  </View>;
}
