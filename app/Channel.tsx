import type { TracePress } from "./interaction";
import { ActionTip, keys } from "./Shortcuts";
import { createApprovalQueue } from "./approval";
import { ApprovalQueue } from "./ApprovalCard";
import { t, localizeError } from "./i18n";
import { computed, List, signal, Text, View, type InputRef } from "nsh";
import { Button, Input } from "nsh/base";
import type { createChannel, Message } from "./channel-state";
import { Avatar } from "./Avatar";
import { BubbleBody, bubbleStyle } from "./ChatBubble";
import { c, row } from "./palette";
import type { Mascot } from "./sea-mascots";

type Props = {
  press: TracePress; openLocalLink?: (target: string) => Promise<void>;
  channel: ReturnType<typeof createChannel>; width: number; fontSize: number; narrow: boolean;
  toggleRoster: () => void; name: (id: string) => string | undefined; mascot: (id: string) => Mascot; photo?: (id: string) => string | undefined;
  tint: (id: string) => string; participants: string[]; composition: (active: boolean) => void;
};
const labels: Record<string, [string, string]> = {
  queued: ["排队中", "Queued"], sent: ["已发出", "Sent"], delivered: ["已送达", "Delivered"], guiding: ["正在引导", "Guiding"], guided: ["已引导", "Guided"],
  deferred: ["等待下一轮", "Waiting for next turn"], sending: ["正在发送", "Sending"], accepted: ["已接收", "Received"], failed: ["失败", "Failed"], unconfirmed: ["待核查", "Unconfirmed"],
  expired: ["已失效", "Expired"], cancelled: ["已取消", "Canceled"], answered: ["已答复", "Answered"], superseded: ["已替换", "Replaced"], completed: ["已完成", "Completed"],
};

const label = (status: string) => labels[status] ? t(...labels[status]) : status;

export function Channel(p: Props) {
  const ch = p.channel, height = signal(22);
  const orderApprovals = createApprovalQueue();
  const approvals = computed(() => orderApprovals(ch.state()?.approvals ?? []));
  let input: InputRef | undefined;
  const name = (id: string) => p.name(id) || "Agent";
  function quote(m: Message, value?: string) {
    ch.edit(value ?? ch.draft().text, m.id);
    input?.focus();
  }
  function Entry(r: { item: () => Message }) {
    const m = r.item, mine = () => m().role === "user";
    const hover = signal(false), details = signal(false);
    const source = () => ch.byId().get(m().reply_to);
    return <View testID={`channel-message-${m().id}`} onMouseEnter={() => hover.set(true)} onMouseLeave={() => hover.set(false)}
      style={{ ...row, alignItems: "flex-start", paddingHorizontal: 20, paddingVertical: 8, width: "100%", maxWidth: p.width, alignSelf: "center" }}>
      <If when={!mine()}><Avatar size={40} state="idle" static name={name(m().agent_id)} photo={p.photo?.(m().agent_id)} mascot={p.mascot(m().agent_id)} tint={p.tint(m().agent_id)} /></If>
      <View style={{ flex: 1, alignItems: mine() ? "flex-end" : "flex-start", gap: 4 }}>
        <If when={!mine()}><Text style={{ fontSize: 12, color: c.muted, paddingLeft: 8 }}>{name(m().agent_id)}</Text></If>
        <If when={source()}>{original => <Text style={{ color: c.muted, fontSize: 13, numberOfLines: 2, paddingHorizontal: 10 }}>↳ {original().text}</Text>}</If>
        <View style={{ ...row, justifyContent: mine() ? "flex-end" : "flex-start", width: "100%", gap: 4 }}>
          <View style={bubbleStyle(mine())}><BubbleBody openLocalLink={p.openLocalLink} user={mine()} text={m().text} streaming={false} size={p.fontSize} /></View>
          <If when={!mine()}><Button testID={`channel-reply-${m().id}`} accessibilityLabel={t("引用频道消息", "Quote channel message")} onPress={() => p.press("channel", () => quote(m()))}
            style={{ opacity: hover() ? 1 : 0, padding: 6, borderRadius: 14 }} hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ opacity: 1, backgroundColor: c.bubble }}>
            <Text style={{ fontSize: 16, color: c.muted }}>↩</Text>
          </Button></If>
        </View>
        <If when={m().status === "pending" && m().options?.length && !ch.draft().text}>
          <View style={{ ...row, flexWrap: "wrap", opacity: hover() ? 1 : 0, gap: 3 }}>
            <Each of={m().options}>{option => <Button accessibilityLabel={option()} onPress={() => p.press("channel", () => quote(m(), option()))} style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 13 }} hoverStyle={{ backgroundColor: c.bubble }}>
              <Text style={{ fontSize: 13, color: c.muted }}>{option()}</Text>
            </Button>}</Each>
          </View>
        </If>
        <If when={m().question_id && m().status !== "pending"}><Text style={{ paddingLeft: 12, fontSize: 12, color: c.muted, numberOfLines: 2 }}>{m().answer ? "✓ " + m().answer : label(m().status)}</Text></If>
        <If when={m().deliveries?.length}>
          <Button testID={`channel-details-${m().id}`} onPress={() => p.press("channel", () => details.set(!details()))} style={{ paddingHorizontal: 10 }}>
            <Text style={{ fontSize: 12, color: c.muted, numberOfLines: 1 }}>{m().deliveries.map(d => name(d.agent_id)).join(t("、", ", "))} {details() ? "⌃" : "⌄"}</Text>
          </Button>
          <If when={details()}><Each of={m().deliveries}>{d => <Text style={{ fontSize: 13, lineHeight: 19, color: c.muted }}>{name(d().agent_id)} · {label(d().status)}　{d().text}</Text>}</Each></If>
        </If>
      </View>
    </View>;
  }

  return <View style={{ flex: 1 }}>
    <View style={{ height: 96, alignItems: "center", justifyContent: "center", paddingTop: 10, gap: 3 }}>
      <View style={{ ...row, gap: 0 }}>
        <Each of={p.participants.slice(0, 3)}>{id => <View style={{ marginHorizontal: -4 }}><Avatar name={name(id())} photo={p.photo?.(id())} mascot={p.mascot(id())} tint={p.tint(id())} state="idle" size={42} static /></View>}</Each>
      </View>
      <Text style={{ fontSize: 12, color: c.text, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 2, backgroundColor: c.card }}>{t("请示频道", "Requests")}</Text>
      <If when={p.narrow}><Button onPress={p.toggleRoster} style={{ position: "absolute", left: 12, top: 48 }}><Text style={{ fontSize: 13, color: c.muted }}>{t("切换 Agent", "Switch agent")}</Text></Button></If>
    </View>
    <If when={ch.state()?.messages.length} else={<View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: c.muted, fontSize: 14 }}>{ch.state() ? t("需要你决定时，Agent 会来这里问你。", "Agents will ask for your input here.") : t("正在打开频道…", "Opening channel…")}</Text>
    </View>}>
      <List testID="channel-messages" each={ch.state()?.messages ?? []} keyExtractor={m => m.id} estimatedItemSize={92} initialScrollAtEnd maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 60 }}
        style={{ flex: 1 }} contentStyle={{ paddingBottom: 12 }}>{item => <Entry item={item} />}</List>
    </If>
    <View style={{ alignSelf: "center", width: "100%", maxWidth: p.width, paddingHorizontal: 20, paddingBottom: 18, gap: 6 }}>
      <ApprovalQueue queue={approvals()} width={p.width} disabled={ch.deciding()}
        decide={(id, choice) => p.press("approval", () => {
          const first = approvals().first;
          if (first?.id === id && choice !== "session") void ch.decide(first, choice === "once");
        })} />
      <If when={ch.error() || (ch.state()?.busy && !ch.state()?.approvals?.length)}><Text style={{ fontSize: 13, color: c.muted, paddingHorizontal: 12, numberOfLines: 3 }}>{localizeError(ch.error()) || t("正在协调…", "Coordinating…")}</Text></If>
      <If when={ch.draft().quote}><View style={{ ...row, paddingHorizontal: 12 }}>
        <Text style={{ flex: 1, color: c.muted, fontSize: 13, numberOfLines: 2 }}>↳ {ch.byId().get(ch.draft().quote)?.text ?? t("原消息不可用", "Original message unavailable")}</Text>
        <Button accessibilityLabel={t("取消引用", "Remove quote")} onPress={() => p.press("channel", () => ch.edit(ch.draft().text, ""))}><Text style={{ color: c.muted, fontSize: 18 }}>×</Text></Button>
      </View></If>
      <View style={{ ...row, gap: 4, padding: 7, paddingLeft: 16, borderWidth: 1, borderColor: c.line, borderRadius: 27, backgroundColor: c.card, alignItems: "flex-end" }}>
        <Input ref={ref => { input = ref; }} autoFocus accessibilityLabel={t("在请示频道发消息", "Message the requests channel")} testID="channel-composer"
          value={ch.draft().text} onChange={e => ch.edit(e.value)} placeholder={t("发消息…", "Message…")} onCompositionChange={e => p.composition(e.composing)}
          multiline submitBehavior="submit" onSubmit={() => { void ch.send(); }} onContentSizeChange={e => height.set(Math.max(22, Math.min(132, e.size.height)))}
          style={{ flex: 1, height: Math.max(height(), p.fontSize + 6) + 10, paddingHorizontal: 4, paddingVertical: 5, fontSize: p.fontSize, lineHeight: p.fontSize + 6, color: c.text, placeholderColor: c.muted }} />
        <Button testID="channel-send" tooltip={<ActionTip label={t("发送到请示频道", "Send to requests channel")} shortcut={keys.send} showNewline />} accessibilityLabel={t("发送到请示频道", "Send to requests channel")} disabled={!ch.state() || ch.sending() || !ch.draft().text.trim()} onPress={() => p.press("channel", () => { void ch.send(); })}
          style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c.accent, opacity: !ch.state() || ch.sending() || !ch.draft().text.trim() ? 0.35 : 1, justifyContent: "center", alignItems: "center" }}>
          <Text style={{ fontSize: 20, color: c.onAccent }}>↑</Text>
        </Button>
      </View>
    </View>
  </View>;
}
