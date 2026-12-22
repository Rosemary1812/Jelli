import { ActionTip } from "./Shortcuts";
import { t, localizeError } from "./i18n";
import { Canvas, effect, Path2D, reduceMotion, signal, Text, View } from "nsh";
import { Button, Tooltip } from "nsh/base";
import { c, dark, row } from "./palette";

export function failureLabel(reason: string) {
  const detail = reason.trim();
  if (/already has (?:an active|a live local) writer/i.test(detail))
    return t("对话已在别处打开，请先在那里关闭", "Close this chat in the other window first");
  if (/网络连接已断开|network is unreachable|ENETUNREACH|ENETDOWN/i.test(detail))
    return t("网络中断，消息未发出", "Offline. Message not sent.");
  if (/^找不到 .+ 程序 /.test(detail)) return t("找不到本地引擎，消息未发出", "Local engine missing. Message not sent.");
  if (/timed out|timeout|超时/i.test(detail)) return t("连接超时，消息未发出", "Connection timed out. Message not sent.");
  if (/ECONNREFUSED|connection refused/i.test(detail)) return t("连接被拒绝，消息未发出", "Connection refused. Message not sent.");
  return detail && detail.length <= 42 && /[\u4e00-\u9fff]/.test(detail) && !/[\r\n]/.test(detail)
    ? localizeError(detail) : t("消息未发出", "Message not sent");
}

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

export function MessageRetry(p: {
  id: string; reason: string; pending: boolean; disabled: boolean; retry: () => void;
}) {
  return <View style={{ ...row, maxWidth: "100%", gap: 6, marginTop: 3 }}>
    <If when={!p.pending}><View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dark() ? "#ff958a" : "#d77b6a" }} /></If>
    <View style={{ flexShrink: 1 }} tooltip={p.reason && !p.pending ?
      <Tooltip placement="top" style={{ maxWidth: 340, padding: 8, borderRadius: 8, backgroundColor: c.text }}>
        <Text style={{ fontSize: 12, color: c.paper }}>{p.reason}</Text>
      </Tooltip> : undefined}>
      <Text style={{ fontSize: 12, color: dark() ? "#bbb7c0" : "#706c74" }}>{p.pending ? t("正在重新发送…", "Resending…") : failureLabel(p.reason)}</Text>
    </View>
    <ResendButton id={`retry-${p.id}`} pending={p.pending} disabled={p.disabled} retry={p.retry} />
  </View>;
}
