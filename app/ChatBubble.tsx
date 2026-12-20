import { t } from "./i18n";
import { Text, View, type ViewStyle } from "nsh";
import { TextView } from "nsh/base";
import { c } from "./palette";

export function bubbleStyle(user: boolean): ViewStyle {
  return { maxWidth: "88%", flexShrink: 1, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 22, backgroundColor: user ? c.mine : c.bubble };
}

export function BubbleBody(p: { user: boolean; text: string; streaming: boolean; size: number }) {
  return <If when={p.text} else={<Text style={{ color: p.user ? c.mineText : c.muted, fontSize: 15 }}>{t("正在想…", "Thinking…")}</Text>}>
    <If when={p.user} else={<TextView markdown={p.text} options={{ streaming: p.streaming }} selectable styles={{ root: { color: c.text, fontSize: p.size, lineHeight: p.size + 6 } }} />}>
      <View selectable><Text style={{ fontSize: p.size, lineHeight: p.size + 6, color: c.mineText }}>{p.text}</Text></View>
    </If>
  </If>;
}
