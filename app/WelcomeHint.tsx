import { Canvas, Path2D, Text, View } from "nsh";
import { t } from "./i18n";
import { c } from "./palette";

export const welcomeHintWidth = () => t("zh", "en") === "zh" ? 320 : 486;

// The open edge overlaps the card's left border so the tail has no seam.
const tail = new Path2D("M8 1 C8 5 1 6 1 9 C1 12 8 13 8 17");

export function WelcomeHint(p: { width: number }) {
  return <View testID="welcome-hint" style={{
    width: p.width, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 14,
    backgroundColor: c.card, borderWidth: 1, borderColor: c.line, pointerEvents: "none",
  }}>
    <Canvas style={{ position: "absolute", left: -8.5, top: "50%", marginTop: -9, width: 10, height: 18 }} draw={ctx => {
      ctx.fillStyle = c.card;
      ctx.fill(tail);
      ctx.strokeStyle = c.line;
      ctx.lineWidth = 1;
      ctx.stroke(tail);
    }} />
    <Text style={{ fontSize: 13, lineHeight: 20, color: c.muted }}>
      {t("你可以这样告诉我：", "You can tell me something like ")}
      <Text style={{ fontSize: 14, color: c.text }}>{t("“以后帮我整理读书笔记。”", "“Keep my reading notes organized.”")}</Text>
    </Text>
    <Text style={{ fontSize: 13, lineHeight: 20, color: c.muted }}>{t("也可以直接给我一个任务。", "Or just give me a task.")}</Text>
  </View>;
}
