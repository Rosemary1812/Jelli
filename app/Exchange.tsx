import { List, Text, View, type ListRef } from "nsh";
import { Button } from "nsh/base";
import type { Personal } from "personal/native";
import { Avatar } from "./Avatar";
import { BubbleBody, bubbleStyle } from "./ChatBubble";
import { Media } from "./Media";
import { c, row } from "./palette";
import type { Mascot } from "./sea-mascots";
import { clockTime, dayLabel, timestamp } from "./sidebar-dates";

type Message = Awaited<ReturnType<typeof Personal.snapshot>>["messages"][number];
type Identity = { name: string; mascot: Mascot; tint: string };
export type ExchangeTarget = { peer: string; anchor: string };

export function peerOf(m: Message, me: string) {
  return m.exchangeFrom === me ? m.exchangeTo : m.exchangeTo === me ? m.exchangeFrom : "";
}

export function ExchangeLink(p: { message: () => Message; me: string; identity: (id: string) => Identity; open: (target: ExchangeTarget) => void }) {
  const peer = () => peerOf(p.message(), p.me);
  const other = () => p.identity(peer());
  const label = () => p.message().exchangeFrom === p.me ? "已联系" : "消息来自";
  return <View style={{ width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 24, paddingVertical: 2, alignItems: "flex-start" }}>
    <Button testID={`exchange-${p.message().id}`} accessibilityLabel={`${label()} ${other().name}`}
      onPress={() => p.open({ peer: peer(), anchor: p.message().id })}
      style={{ ...row, gap: 5, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 14, maxWidth: "100%" }}
      hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ backgroundColor: c.selected }}>
      <Text style={{ fontSize: 13, color: c.muted }}>{label()}</Text>
      <Avatar size={20} state="idle" static mascot={other().mascot} tint={other().tint} />
      <Text style={{ fontSize: 13, color: c.muted, flexShrink: 1, numberOfLines: 1 }}>{other().name}</Text>
    </Button>
  </View>;
}

export function Exchange(p: {
  target: () => ExchangeTarget; me: string; identity: (id: string) => Identity;
  open: (id: string) => void; close: () => void; messages: () => Message[];
  size: number; client: typeof Personal;
}) {
  const history = () => p.messages().filter(m => peerOf(m, p.me) === p.target().peer);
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
    return <Button accessibilityLabel={`前往 ${person().name} 的聊天`} onPress={() => p.open(props.id)}
      style={{ ...row, gap: 6, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 18, flexShrink: 1 }} hoverStyle={{ backgroundColor: c.bubble }}>
      <Avatar state="idle" size={24} static mascot={person().mascot} tint={person().tint} />
      <Text style={{ fontSize: 15, color: c.text, numberOfLines: 1, flexShrink: 1 }}>{person().name}</Text>
    </Button>;
  }
  function Entry(props: { item: () => Message }) {
    const m = props.item;
    const sender = () => p.identity(m().exchangeFrom);
    const time = () => timestamp(m().at);
    return <View style={{ ...row, alignItems: "flex-start", width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 20, paddingVertical: 10 }}>
      <Button accessibilityLabel={`打开 ${sender().name} 的聊天`} onPress={() => p.open(m().exchangeFrom)} style={{ marginTop: 22 }}>
        <Avatar state="idle" static size={30} mascot={sender().mascot} tint={sender().tint} />
      </Button>
      <View style={{ flex: 1, alignItems: "flex-start", gap: 6 }}>
        <View style={row}>
          <Text style={{ fontSize: 13, color: c.muted, flexShrink: 1, numberOfLines: 1 }}>{sender().name}</Text>
          <Text style={{ fontSize: 11, color: c.rosterMuted }}>{time() === undefined ? "" : `${dayLabel(time())} ${clockTime(time()!)}`}</Text>
        </View>
        <If when={m().text}><View testID={`private-${m().id}`} style={bubbleStyle(false)}>
          <BubbleBody user={false} text={m().text} streaming={m().status === "streaming"} size={p.size} />
        </View></If>
        <Each of={m().content.filter(group => group.kind === "files")}>{file => <Media client={p.client} content={file()} />}</Each>
      </View>
    </View>;
  }
  return <View testID="exchange-history" style={{ flex: 1, backgroundColor: c.paper, alignItems: "center", paddingTop: 34, paddingBottom: 18 }}>
    <View style={{ ...row, gap: 3, maxWidth: "94%", padding: 3, borderRadius: 24, backgroundColor: c.card, borderWidth: 1, borderColor: c.line, boxShadow: "0 3px 12px rgba(0,0,0,0.06)" }}>
      <Person id={p.me} /><Text style={{ fontSize: 16, color: c.rosterMuted }}>⇄</Text><Person id={p.target().peer} />
    </View>
    <View style={{ flex: 1, width: "100%" }} onLayout={locate}>
      <List ref={list} each={history()} keyExtractor={m => m.id} estimatedItemSize={96} style={{ flex: 1 }}
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 60 }} contentStyle={{ paddingVertical: 16 }}>{item => <Entry item={item} />}</List>
    </View>
    <Button testID="close-exchange" accessibilityLabel="关闭对话" onPress={p.close} style={{ paddingHorizontal: 20, paddingVertical: 10, borderRadius: 22, backgroundColor: c.bubble }} hoverStyle={{ backgroundColor: c.selected }}>
      <Text style={{ fontSize: 14, color: c.text }}>关闭对话</Text>
    </Button>
  </View>;
}
