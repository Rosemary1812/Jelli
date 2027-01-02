import { peerOf } from "./exchange-groups";
import { ActionTip, keys } from "./Shortcuts";
import { t } from "./i18n";
import { computed, List, Text, View, type ListRef } from "nsh";
import { Button } from "nsh/base";
import type { Jelli } from "jelli/native";
import { Avatar } from "./Avatar";
import { BubbleBody, bubbleStyle } from "./ChatBubble";
import { Media } from "./Media";
import { c, row } from "./palette";
import type { Mascot } from "./sea-mascots";
import { clockTime, dayLabel, timestamp } from "./sidebar-dates";

type Message = Awaited<ReturnType<typeof Jelli.snapshot>>["messages"][number];
type Identity = { photo?: string; name: string; mascot: Mascot; tint: string };
export type ExchangeTarget = { peer: string; anchor: string };

export function ExchangeLink(p: { me: string; count: number; message: () => Message; identity: (id: string) => Identity; open: (target: ExchangeTarget) => void }) {
  const peer = () => peerOf(p.message(), p.me);
  const english = () => p.count === 1 ? "1 message with" : `${p.count} messages with`;
  const total = () => `交流了 ${p.count} 条消息`;
  const other = () => p.identity(peer());
  return <View style={{ width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 24, paddingVertical: 4, alignItems: "center" }}>
    <Button testID={`exchange-${p.message().id}`} accessibilityLabel={t(`与 ${other().name} ${total()}`, `${english()} ${other().name}`)}
      onPress={() => p.open({ peer: peer(), anchor: p.message().id })}
      style={{ ...row, gap: 4, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 14, maxWidth: "100%" }}
      hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ backgroundColor: c.selected }}>
      <Text style={{ fontSize: 12, color: c.muted }}>{t("与", english())}</Text>
      <Avatar size={18} state="idle" static photo={other().photo} mascot={other().mascot} tint={other().tint} />
      <Text style={{ fontSize: 12, color: c.muted, flexShrink: 1, numberOfLines: 1 }}>{other().name}</Text>
      <If when={t("zh", "en") === "zh"}><Text style={{ fontSize: 12, color: c.muted }}>{total()}</Text></If>
      <Text style={{ fontSize: 16, color: c.rosterMuted }}>›</Text>
    </Button>
  </View>;
}

export function Exchange(p: {
  target: () => ExchangeTarget; me: string; identity: (id: string) => Identity;
  open: (id: string) => void; close: () => void; messages: () => Message[];
  size: number; client: typeof Jelli;
}) {
  const history = computed(() => p.messages().filter(m => peerOf(m, p.me) === p.target().peer));
  let list: ListRef | undefined, positioned = false;
  function locate() {
    if (positioned) return;
    const index = history().findIndex(m => m.id === p.target().anchor);
    if (!list || index < 0) return;
    positioned = true;
    list.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  }
  function Person(props: { id: string }) {
    const person = () => p.identity(props.id);
    return <Button accessibilityLabel={t(`前往 ${person().name} 的聊天`, `Go to chat with ${person().name}`)} onPress={() => p.open(props.id)}
      style={{ ...row, gap: 6, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 18, flexShrink: 1 }} hoverStyle={{ backgroundColor: c.bubble }}>
      <Avatar state="idle" size={24} static photo={person().photo} mascot={person().mascot} tint={person().tint} />
      <Text style={{ fontSize: 15, color: c.text, numberOfLines: 1, flexShrink: 1 }}>{person().name}</Text>
    </Button>;
  }
  function Entry(props: { item: () => Message; index: () => number }) {
    const m = props.item;
    const sender = () => p.identity(m().exchangeFrom);
    const heading = () => {
      const time = timestamp(m().at);
      if (time === undefined) return "";
      const previous = history()[props.index() - 1];
      const last = previous && timestamp(previous.at);
      if (last !== undefined && time - last < 5 * 60_000 && new Date(time).toDateString() === new Date(last).toDateString()) return "";
      return `${dayLabel(time)} ${clockTime(time)}`;
    };
    return <View style={{ width: "100%", maxWidth: 800, alignSelf: "center", paddingHorizontal: 20 }}>
      <If when={heading()}><Text testID={`exchange-time-${m().id}`} style={{ alignSelf: "center", fontSize: 12, color: c.muted, paddingVertical: 14 }}>{heading()}</Text></If>
      <View style={{ ...row, alignItems: "flex-end", gap: 8, paddingVertical: 8 }}>
        <Button accessibilityLabel={t(`打开 ${sender().name} 的聊天`, `Open chat with ${sender().name}`)} onPress={() => p.open(m().exchangeFrom)} style={{ marginBottom: 5 }}>
          <Avatar state="idle" static size={28} photo={sender().photo} mascot={sender().mascot} tint={sender().tint} />
        </Button>
        <View style={{ flex: 1, alignItems: "flex-start", gap: 5 }}>
          <Text style={{ fontSize: 12, color: c.muted, marginLeft: 12, numberOfLines: 1, maxWidth: "90%" }}>{sender().name}</Text>
          <If when={m().text}><View testID={`private-${m().id}`} style={{ ...bubbleStyle(false), maxWidth: "78%", paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20 }}>
            <BubbleBody openLocalLink={p.client.openLocalLink} user={false} text={m().text} streaming={m().status === "streaming"} size={p.size} />
          </View></If>
          <Each of={m().content.filter(group => group.kind === "files")}>{file => <Media client={p.client} content={file()} />}</Each>
        </View>
      </View>
    </View>;
  }
  return <View testID="exchange-history" style={{ flex: 1, backgroundColor: c.paper, alignItems: "center", paddingTop: 34, paddingBottom: 18 }}>
    <View style={{ ...row, gap: 3, maxWidth: "94%", padding: 3, borderRadius: 24, backgroundColor: c.card, borderWidth: 1, borderColor: c.line, boxShadow: "0 3px 12px rgba(0,0,0,0.06)" }}>
      <Person id={p.me} /><Text style={{ fontSize: 16, color: c.rosterMuted }}>⇄</Text><Person id={p.target().peer} />
    </View>
    <View style={{ flex: 1, width: "100%", marginBottom: 12 }} onLayout={locate}>
      <List testID="exchange-messages" ref={list} each={history()} keyExtractor={m => m.id} estimatedItemSize={96} style={{ flex: 1 }}
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 60 }} contentStyle={{ paddingVertical: 16 }}>{(item, index) => <Entry item={item} index={index} />}</List>
      <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 16, pointerEvents: "none",
        backgroundColor: c.paper, maskImage: "linear-gradient(transparent, white)" }} />
    </View>
    <Button testID="close-exchange" tooltip={<ActionTip label={t("关闭对话", "Close conversation")} shortcut={keys.close} onEscape={p.close} />} accessibilityLabel={t("关闭对话", "Close conversation")} onPress={p.close} style={{ paddingHorizontal: 16, paddingVertical: 9, borderRadius: 20, backgroundColor: c.bubble }} hoverStyle={{ backgroundColor: c.selected }}>
      <Text style={{ fontSize: 14, color: c.text }}>{t("关闭对话", "Close conversation")}</Text>
    </Button>
  </View>;
}
