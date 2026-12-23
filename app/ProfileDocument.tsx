import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import type { Jelli } from "jelli/native";
import { localizeError, t } from "./i18n";
import { c, row } from "./palette";

const keys = ["bio", "duty", "preferences"] as const;
type Field = typeof keys[number];
type Profile = Record<Field, string> & { revision: string; document: string };
const label = (key: Field) => key === "bio" ? t("简介", "Bio") : key === "duty" ? t("职责", "Responsibilities") : t("协作偏好", "Collaboration preferences");

export function ProfileDocument(p: { id: string; name: string; client: typeof Jelli; viewport: {width: number; height: number}; close: () => void; identity: () => void }) {
  const id = p.id;
  const saved = signal<Profile | null>(null), draft = signal<Record<Field, string> | null>(null);
  const error = signal(""), busy = signal(false);
  let mounted = true;
  cleanup(() => { mounted = false; });
  void p.client.desktopProfile(id).then(raw => { if (mounted) saved.set(JSON.parse(raw)); })
    .catch(e => { if (mounted) error.set(String(e)); });
  async function save() {
    const edit = draft(), before = saved();
    if (!edit || !before || busy()) return;
    const changed = (key: Field) => edit[key] === before[key] ? undefined : edit[key];
    busy.set(true); error.set("");
    try {
      if (keys.some(k => changed(k) !== undefined)) await p.client.saveDesktopProfile(id, before.revision, changed("bio"), changed("duty"), changed("preferences"));
      if (mounted) p.close();
    } catch (e) { if (mounted) error.set(String(e)); }
    finally { if (mounted) busy.set(false); }
  }
  const button = (text: string, press: () => void, primary = false) => <Button accessibilityLabel={text} disabled={busy()} onPress={press}
    hoverStyle={{ backgroundColor: primary ? c.accentHover : c.bubble }} style={{ paddingHorizontal: 14, height: 34, borderRadius: 17, justifyContent: "center", backgroundColor: primary ? c.accent : c.paper }}>
    <Text style={{ color: primary ? c.onAccent : c.text, fontSize: 13 }}>{text}</Text></Button>;
  const width = () => Math.min(560, p.viewport.width - 24), height = () => Math.min(520, p.viewport.height - 24);
  return <Dialog testID="profile-document" accessibilityLabel={t("Agent 档案", "Agent profile")} onOpenChange={e => { if (!e.open && !busy()) p.close(); }}
    backdropStyle={{ backgroundColor: "#00000028" }} style={{ position: "absolute", width: width(), height: height(), left: (p.viewport.width - width()) / 2, top: (p.viewport.height - height()) / 2, padding: 22, gap: 14, borderRadius: 20, backgroundColor: c.card }}>
    <View style={{ ...row, justifyContent: "space-between", gap: 12 }}><Text style={{ flex: 1, fontSize: 20, fontWeight: "600", color: c.text, numberOfLines: 1 }}>{p.name}</Text>
      <If when={!draft()}>{button(t("名称与头像", "Name & avatar"), p.identity)}</If></View>
    <Text style={{ color: c.muted, fontSize: 13 }}>{draft() ? t("编辑档案", "Edit profile") : t("PROFILE.md · 只读", "PROFILE.md · Read only")}</Text>
    <Scroll style={{ flex: 1 }} contentStyle={{ gap: 12 }}>
      <If when={draft()} else={<Text style={{ color: c.text, fontSize: 15 }}>{saved()?.document.replace(/^<!-- (?:jelli|tidepool)-name:(?:start|end) -->\r?\n?/gm, "") ?? (error() ? "" : t("正在读取…", "Loading…"))}</Text>}>
        <Each of={[...keys]}>{key => <View style={{ gap: 4 }}><Text style={{ color: c.muted, fontSize: 13 }}>{label(key())}</Text>
          <Input testID={`profile-${key()}`} multiline accessibilityLabel={label(key())} value={draft()?.[key()] ?? ""} onChange={e => { if (draft()) draft.set({ ...draft()!, [key()]: e.value }); }}
            style={{ height: 76, borderRadius: 8, padding: 9, backgroundColor: c.paper, color: c.text }} /></View>}</Each></If>
    </Scroll>
    <If when={error()}><Text style={{ color: "#c14e42", fontSize: 13 }}>{localizeError(error())}</Text></If>
    <View style={{ ...row, justifyContent: "flex-end", gap: 8 }}>{button(draft() ? t("取消", "Cancel") : t("关闭", "Close"), p.close)}
      <If when={saved()}>{button(draft() ? t("保存", "Save") : t("编辑档案", "Edit profile"), () => { if (draft()) void save(); else draft.set({ ...saved()! }); }, true)}</If></View>
  </Dialog>;
}
