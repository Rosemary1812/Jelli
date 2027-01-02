import { t, localizeError } from "./i18n";
import { c } from "./palette";
import { cleanup, colorScheme, effect, platform, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { Jelli } from "jelli/native";
import { GenUIWebView } from "./GenUIWebView";
import { genuiPage, parsePageEvent, type Submission } from "./genui-page";

type Presentation = Awaited<ReturnType<typeof Jelli.snapshot>>["messages"][number]["content"][number];
type Page = { title: string; html: string; state: unknown; revision: number; submitted: boolean };
function parsePage(raw: string): Page | null {
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || !("title" in v) || typeof v.title !== "string"
      || !("html" in v) || typeof v.html !== "string" || !("state" in v)
      || !("revision" in v) || typeof v.revision !== "number" || !Number.isInteger(v.revision)
      || !("submitted_id" in v) || !(v.submitted_id === null || typeof v.submitted_id === "string")) return null;
    return { title: v.title, html: v.html, state: v.state, revision: v.revision, submitted: v.submitted_id !== null };
  } catch { return null; }
}

const ink = () => colorScheme() === "dark" ? "#eeeeee" : "#262529";
const muted = () => colorScheme() === "dark" ? "#b5afb9" : "#68616c";
const paper = () => colorScheme() === "dark" ? "#242428" : "#ffffff";
const border = () => colorScheme() === "dark" ? "#48424d" : "#ded9e1";

export function GenUI(p: { client: typeof Jelli; content: () => Presentation }) {
  if (platform.os !== "macos") return <Text>{t("此平台暂不支持隔离交互页面，请使用聊天摘要。", "Interactive pages are unavailable on this platform. See the chat summary.")}</Text>;
  const open = signal(false);
  const page = () => p.content().version === 1 ? parsePage(p.content().data) : null;
  let displayedRevision = page()?.revision;
  effect(() => {
    const next = page()?.revision;
    if (next !== displayedRevision) { displayedRevision = next; open.set(false); }
  });
  return <View style={{ gap: 12, width: "100%", padding: 12, borderRadius: 12, borderWidth: 1, borderColor: border(), backgroundColor: paper() }}>
    <Button testID={`ui-open-${p.content().id}`} onPress={() => open.set(!open())} disabled={!page()} style={{ gap: 6, width: "100%" }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", width: "100%" }}>
        <Text style={{ color: muted(), fontSize: 11 }}>{page()?.submitted ? t("交互页面 · 已提交", "Interactive page · Submitted") : t("交互页面", "Interactive page")}</Text>
        <Text style={{ color: muted(), fontSize: 12 }}>{page() ? open() ? t("收起 ↑", "Collapse ↑") : t("打开 ↗", "Open ↗") : t("暂不支持", "Unsupported")}</Text>
      </View>
      <Text style={{ color: ink(), fontSize: 14, width: "100%" }}>{page()?.title ?? t("此版本的交互页面暂不支持，请查看聊天摘要。", "Unsupported page version. See the chat summary.")}</Text>
    </Button>
    <If when={open()}><PagePanel client={p.client} content={p.content} /></If>
  </View>;
}

function PagePanel(p: { client: typeof Jelli; content: () => Presentation }) {
  const content = p.content();
  const page = parsePage(content.data);
  if (!page) return <Text>{t("页面记录无法读取", "Cannot read saved page")}</Text>;
  const revision = page.revision;
  const token = p.client.newId();
  let eventId = p.client.newId();
  const pending = signal<Submission | null>(null), error = signal(""), loaded = signal(false), sending = signal(false), sent = signal(page.submitted);
  effect(() => { if (parsePage(p.content().data)?.submitted) { sent.set(true); pending.set(null); } });
  const source = genuiPage(page.html, page.state, token);
  const timer = setTimeout(() => { if (!loaded()) error.set("页面加载超时，请收起后重试；聊天摘要仍可使用。"); }, 12000);
  cleanup(() => clearTimeout(timer));
  async function submit() {
    const value = pending();
    if (!value || sending() || sent()) return;
    sending.set(true); error.set("");
    try {
      await p.client.submitUi(content.agentId, content.id, revision, eventId, value.action, JSON.stringify(value.data));
      sent.set(true); pending.set(null);
    } catch (e) { error.set(String(e)); } finally { sending.set(false); }
  }
  return <View style={{ gap: 8, width: "100%" }}>
    <Text style={{ fontSize: 12, color: muted() }}>{t("页面内调整不会发送消息。提交后，请在下方确认发送。", "Editing this page sends no messages. Confirm below after submitting.")}</Text>
    <If when={!loaded() && !error()}><Text style={{ color: muted(), fontSize: 12 }}>{t("正在加载页面…", "Loading page…")}</Text></If>
    <GenUIWebView testID={`ui-web-${p.content().id}`} html={source} style={{ height: 340, width: "100%", backgroundColor: "#ffffff" }}
      onLoad={() => loaded.set(true)} onError={e => error.set(`页面不可用：${e.message}`)}
      onMessage={e => { if (!sent() && !sending() && !pending()) { const event = parsePageEvent(e.data, token); if (event?.kind === "error") error.set(`页面脚本错误：${event.message}`); else if (event?.kind === "submission") { eventId = p.client.newId(); pending.set(event.value); error.set(""); } } }} />
    <If when={pending() && !sent()}><View style={{ gap: 8, padding: 10, borderWidth: 1, borderColor: border(), borderRadius: 8 }}>
      <Text style={{ fontSize: 12, color: muted() }}>{t(`确认操作 · ${pending()?.action}`, `Confirm action · ${pending()?.action}`)}</Text>
      <Text style={{ fontSize: 12, color: muted() }}>{t("以下数据已固定。要修改，请先返回调整，再提交。", "To change these values, go back, edit and submit again.")}</Text>
      <Scroll style={{ maxHeight: 120, marginRight: -10 }} contentStyle={{ paddingRight: 12 }}><View selectable><Text style={{ fontSize: 12, color: muted() }}>{JSON.stringify(pending()?.data, null, 2)}</Text></View></Scroll>
      <Button testID={`ui-confirm-${p.content().id}`} disabled={sending()} onPress={() => { void submit(); }} style={{ padding: 10, borderRadius: 10, backgroundColor: c.accent }}>
        <Text style={{ color: c.onAccent, fontSize: 14 }}>{sending() ? t("正在发送…", "Sending…") : t("确认发送给原 Agent", "Send to original agent")}</Text>
      </Button>
      <Button disabled={sending()} onPress={() => pending.set(null)} style={{ padding: 8 }}><Text style={{ color: muted(), fontSize: 12 }}>{t("返回调整", "Go back")}</Text></Button>
    </View></If>
    <If when={sent()}><Text style={{ fontSize: 12, color: muted() }}>{t("已发送给原 Agent，请在聊天中查看回复。此版本不能重复提交。", "Sent to the original agent. See the reply in chat. You cannot submit again.")}</Text></If>
    <If when={error()}><Text style={{ fontSize: 12, color: "#b45147" }}>{localizeError(error())}</Text></If>
  </View>;
}
