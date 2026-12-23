import { t } from "./i18n";
import { Canvas, effect, Path2D, reduceMotion, signal } from "nsh";
import { Button } from "nsh/base";
import { c, dark } from "./palette";

const arrow = new Path2D("M14 8a6 6 0 1 1-2.5-4.87 M9 1l3 2.3-2.5 2.6");

export function ResendButton(p: {
  id: string; reason: string; pending: boolean; disabled: boolean; retry: () => void;
}) {
  const hover = signal(false);
  const angle = signal(0);
  effect(() => {
    if (!p.pending || reduceMotion()) { angle.set(0); return; }
    const start = Date.now();
    const timer = setInterval(() => angle.set((Date.now() - start) * Math.PI / 400), 1000 / 30);
    return () => clearInterval(timer);
  });
  return <Button testID={p.id} accessibilityLabel={p.pending ? t("正在重新发送…", "Resending…") : [t("重新发送", "Resend"), p.reason].filter(Boolean).join(" · ")}
    onPress={p.retry} disabled={p.disabled || p.pending}
    onMouseEnter={() => hover.set(true)} onMouseLeave={() => hover.set(false)}
    style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center", opacity: p.disabled && !p.pending ? 0.45 : 1 }}
    focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}>
    <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
      if (!p.pending && (!hover() || p.disabled)) {
        ctx.strokeStyle = dark() ? "#ff958a" : "#bd5147";
        ctx.lineWidth = 1.45;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(8, 8, 6.35, 0, Math.PI * 2);
        ctx.stroke();
        ctx.stroke(new Path2D("M8 4.7 V8.8 M8 11.2 V11.3"));
        return;
      }
      ctx.save();
      ctx.translate(8, 8); ctx.rotate(angle()); ctx.translate(-8, -8);
      ctx.strokeStyle = dark() ? "#c4c0ca" : "#625e66";
      ctx.lineWidth = 1.4; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.stroke(arrow);
      ctx.restore();
    }} />
  </Button>;
}
