import { Canvas, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "./i18n";
import { c, dark, row } from "./palette";

export function TaskSource(p: { message: string; title: string; open: () => void }) {
  return <Button testID={`task-source-${p.message}`} accessibilityLabel={t(`查看事项 · ${p.title}`, `View task · ${p.title}`)}
    onPress={p.open} hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderColor: c.accent }}
    style={{ ...row, maxWidth: "100%", gap: 5, minHeight: 23, paddingHorizontal: 10, marginBottom: 4,
      borderWidth: 1, borderColor: "transparent", borderRadius: 10 }}>
    <Canvas style={{ width: 15, height: 15 }} draw={ctx => {
      ctx.strokeStyle = dark() ? "#81b5ff" : "#538bd6";
      ctx.lineWidth = 1.45;
      ctx.beginPath();
      ctx.moveTo(4, 4); ctx.lineTo(4, 11);
      ctx.moveTo(4, 5); ctx.quadraticCurveTo(4, 9, 10, 9);
      ctx.stroke();
      for (const [x, y] of [[4, 2.6], [4, 12.4], [11.6, 9]]) {
        ctx.beginPath(); ctx.arc(x, y, 1.45, 0, 2 * Math.PI); ctx.stroke();
      }
    }} />
    <View style={{ flexShrink: 1, minWidth: 0 }}>
      <Text style={{ fontSize: 12, color: c.muted, numberOfLines: 1 }}>{p.title}</Text>
    </View>
    <Text style={{ fontSize: 12, color: c.muted }}>↗</Text>
  </Button>;
}
