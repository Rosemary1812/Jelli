import { ActionTip } from "./Shortcuts";
import { t } from "./i18n";
import { Canvas, effect, Path2D, reduceMotion, signal } from "nsh";
import { Button } from "nsh/base";
import { c, dark } from "./palette";

const arrow = new Path2D("M14 8a6 6 0 1 1-2.5-4.87 M9 1l3 2.3-2.5 2.6");

export function ResendButton(p: {
  id: string; pending: boolean; disabled: boolean; retry: () => void;
}) {
  const angle = signal(0);
  effect(() => {
    if (!p.pending || reduceMotion()) { angle.set(0); return; }
    const start = Date.now();
    const timer = setInterval(() => angle.set((Date.now() - start) * Math.PI / 400), 1000 / 30);
    return () => clearInterval(timer);
  });
  return <Button testID={p.id} accessibilityLabel={t("重新发送", "Resend")} onPress={p.retry} disabled={p.disabled || p.pending}
    tooltip={<ActionTip placement="bottom" label={p.pending ? t("正在重新发送…", "Resending…") : t("重新发送", "Resend")} />}
    style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center", opacity: p.disabled && !p.pending ? 0.45 : 1 }}
    hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}>
    <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
      ctx.save();
      ctx.translate(8, 8); ctx.rotate(angle()); ctx.translate(-8, -8);
      ctx.strokeStyle = dark() ? "#c4c0ca" : "#625e66";
      ctx.lineWidth = 1.4; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.stroke(arrow);
      ctx.restore();
    }} />
  </Button>;
}
