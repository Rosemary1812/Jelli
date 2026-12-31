import { t } from "./i18n";
import { openUrl, signal, Text, View, type ViewStyle } from "nsh";
import { TextView } from "nsh/base";
import { c } from "./palette";

export function bubbleStyle(user: boolean): ViewStyle {
  return { maxWidth: "88%", flexShrink: 1, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 22, backgroundColor: user ? c.mine : c.bubble };
}

export function BubbleBody(p: { user: boolean; text: string; streaming: boolean; size: number; openLocalLink?: (target: string) => Promise<void> }) {
  return <If when={p.text} else={<Text style={{ color: p.user ? c.mineText : c.muted, fontSize: 15 }}>{t("正在想…", "Thinking…")}</Text>}>
    <If when={p.user} else={<AgentMarkdown openLocalLink={p.openLocalLink} text={p.text} streaming={p.streaming} size={p.size} lineHeight={p.size + 6} />}>
      <View selectable><Text style={{ fontSize: p.size, lineHeight: p.size + 6, color: c.mineText }}>{p.text}</Text></View>
    </If>
  </If>;
}

export function AgentMarkdown(p: { text: string; streaming?: boolean; size: number; lineHeight?: number; color?: string; openLocalLink?: (target: string) => Promise<void> }) {
  const error = signal<{ text: string; message: string } | null>(null);
  async function follow(url: string) {
    const text = p.text;
    error.set(null);
    if ((url.startsWith("/") && !url.startsWith("//")) || /^[a-z]:[\\/]/i.test(url) || /^file:\/\//i.test(url)) {
      try { if (!p.openLocalLink) throw new Error("unavailable"); await p.openLocalLink(url); return; } catch {
        error.set({ text, message: t("无法打开本地文件，请检查文件是否存在及默认应用", "Couldn’t open the local file. Check that it exists and has a default app.") });
        return;
      }
    }
    if (!/^https?:\/\//i.test(url)) {
      error.set({ text, message: t("仅支持打开网页链接和本地文件", "Only web links and local files are supported") });
      return;
    }
    try {
      if ((await openUrl(url)).opened) return;
    } catch {
      // A rejected request and a missing browser need the same recovery.
    }
    error.set({ text, message: t("无法打开链接，请检查默认浏览器或复制网址重试", "Couldn’t open the link. Check your default browser or copy the URL.") });
  }
  return <>
    <TextView markdown={p.text} options={{ streaming: p.streaming ?? false }} selectable onLinkPress={({ url }) => { void follow(url); }}
      styles={{ root: { color: p.color ?? c.text, fontSize: p.size, lineHeight: p.lineHeight } }} />
    <If when={error()?.text === p.text}><Text style={{ color: c.muted, fontSize: 12 }}>{error()?.message}</Text></If>
  </>;
}
