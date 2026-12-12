import { colorScheme, Text, View } from "nsh";

export function RunningSessionCount(p: { count: number; placement: "composer" | "activity" }) {
  const activity = p.placement === "activity";
  const dark = () => colorScheme() === "dark";
  const accent = () => dark() ? "#91afff" : "#345fce";
  return <If when={p.count > 0}>
    <View testID={`running-session-count-${p.placement}`} style={{ flexDirection: "row", alignItems: "center", gap: 8,
      height: activity ? 36 : 26, paddingHorizontal: activity ? 15 : 8,
      backgroundColor: activity ? (dark() ? "#28324a" : "#edf2fe") : "transparent", borderRadius: 9 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: accent() }} />
      <Text style={{ fontSize: 13, fontWeight: activity ? "500" : "400", color: activity ? accent() : (dark() ? "#b4bcc5" : "#616c73") }}>{p.count} 个 session 在运行</Text>
    </View>
  </If>;
}
