import { ActionTip, keys } from "./Shortcuts";
import { t, localizeError } from "./i18n";
import type { Jelli } from "jelli/native";
import { AssistantPicker, type AssistantChoice } from "./AssistantPicker";
import { marineColors, marinePaint } from "./marine-paint";
import { cleanup, keymap, Canvas, Scroll, signal, Text, View } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import { AvatarCropper } from "./AvatarCropper";
import type { Crop } from "./avatar-crop";
import { Avatar } from "./Avatar";
import type { Mascot } from "./sea-mascots";
import { c, row } from "./palette";

const colorNames: Record<string, string> = { 珊瑚红: "Coral red", 橙色: "Orange", 蜜糖: "Honey", 薄荷: "Mint", 海蓝: "Ocean", 靛蓝: "Indigo" };
const animals = () => [
  ["octopus", t("章鱼", "Octopus")], ["ray", t("鳐鱼", "Ray")], ["star", t("海星", "Starfish")],
  ["moon", t("海月水母", "Moon jelly")], ["bell", t("钟形水母", "Bell jelly")], ["ribbon", t("丝带水母", "Ribbon jelly")],
] as const;

export function IdentityEditor(p: { client: typeof Jelli;
  viewport: { width: number; height: number };
  name: string; mascot: Mascot; tint: string;
  photo?: string;
  mainKernel?: string;
  save: (name: string, mascot: Mascot, tint: string, engine: AssistantChoice, photo?: string) => Promise<void>;
  close: () => void;
}) {
  const name = signal(p.name), animal = signal<Mascot>(p.mascot), tint = signal(p.tint);
  const saving = signal(false), error = signal("");
  const source = signal(""), photo = signal<string | undefined>(undefined);
  const preview = () => photo() ?? p.photo;
  const selected = (kind: Mascot) => !preview() && animal() === kind;
  const staged = new Set<string>();
  let closed = false;
  function release() {
    if (!closed || saving()) return;
    for (const path of staged) void p.client.discardAvatar(path).catch(() => {});
    staged.clear();
  }
  cleanup(() => { closed = true; release(); });
  async function prepare(crop?: Crop) {
    if (saving()) return;
    saving.set(true);
    error.set("");
    try {
      const path = crop ? await p.client.cropAvatar(source(), crop.x, crop.y, crop.side) : await p.client.pickAvatar();
      if (!path) return;
      staged.add(path);
      if (closed) return;
      expanded.set(false);
      if (crop) photo.set(path);
      source.set(crop ? "" : path);
    } catch (e) { error.set(e instanceof Error ? e.message : String(e)); }
    finally { saving.set(false); release(); }
  }
  const creating = p.mainKernel !== undefined;
  const title = () => creating ? t("新建 Agent", "New agent") : t("自定义助手", "Customize assistant");
  const action = () => creating ? t("创建 Agent", "Create agent") : t("保存", "Save");
  const expanded = signal(false);
  const engine = signal<AssistantChoice>({ engine: "", kernel: p.mainKernel ?? "", model: "", provider: "", overrideModel: false });
  function dismiss() {
    if (saving()) return;
    if (source()) { source.set(""); error.set(""); }
    else if (expanded()) expanded.set(false);
    else p.close();
  }
  if (creating) cleanup(keymap.bind("escape", dismiss, { when: "always" }));
  const disabled = () => saving() || !!source() || (creating && !name().trim());
  const compact = () => p.viewport.width < 660;
  const width = () => Math.min(compact() ? 380 : 708, p.viewport.width - 24);
  const height = () => Math.min(compact() ? (creating ? 710 : 620) : 422, p.viewport.height - 24);
  const tile = () => Math.max(36, Math.min(compact() ? 65 : 88, Math.floor((width() - 76) / 3),
    Math.floor((height() - (compact() ? (creating ? 420 : 330) : 215)) / (compact() ? 4 : 2))));
  // Reserve space for the name, actions and a usable model list on short windows.
  const short = () => height() < (compact() ? (creating ? 600 : 500) : 380);
  const choicesHeight = () => compact() ? Math.max(0, height() - (creating ? (expanded() ? 272 : 200) : 150)) : height();
  async function save() {
    if (disabled()) return;
    saving.set(true);
    error.set("");
    try {
      if (!name().trim()) throw new Error(t("请输入名字", "Enter a name"));
      await p.save(name().trim(), animal(), tint(), engine(), photo());
      p.close();
    } catch (e) { error.set(e instanceof Error ? e.message : String(e)); }
    finally { saving.set(false); release(); }
  }
  return <Dialog closeOnEscape={!creating} testID="settings-panel" accessibilityLabel={title()} onOpenChange={e => { if (!e.open) dismiss(); }}
    backdropStyle={{ backgroundColor: "#00000028" }}
    style={{ position: "absolute", left: (p.viewport.width - width()) / 2, top: (p.viewport.height - height()) / 2,
      width: width(), height: height(), flexDirection: compact() ? "column" : "row", borderRadius: 20, overflow: "hidden", backgroundColor: c.card }}>
    <Scroll style={{ display: source() ? "none" : undefined, width: compact() ? "100%" : 386, maxHeight: choicesHeight() }}
      contentStyle={{ padding: compact() ? 16 : 26, gap: compact() ? 10 : 20, alignItems: "stretch", justifyContent: "center", minHeight: compact() ? 0 : height() }}>
      <Text style={{ fontSize: 19, fontWeight: "600", color: c.text }}>{title()}</Text>
      <View style={{ gap: 10 }}>
        <Text style={{ fontSize: 13, color: c.muted }}>{t("颜色", "Color")}</Text>
        <View style={{ ...row, justifyContent: "space-between", gap: 2 }}>
          <Each of={marineColors}>{color =>
            <Button testID={tint() === color().tint ? "selected-" + color().label : undefined} selected={tint() === color().tint}
              accessibilityLabel={t(color().label, colorNames[color().label])} disabled={saving()} onPress={() => tint.set(color().tint)}
              focusVisibleStyle={{ borderColor: c.accent }}
              style={{ padding: 3, borderWidth: 2, borderRadius: 24, borderColor: "transparent" }}>
              <Canvas style={{ width: compact() ? 28 : 36, height: compact() ? 28 : 36 }} draw={(cx, size) => {
                const radius = size.width / 2;
                cx.fillStyle = marinePaint(color().tint);
                cx.beginPath();
                cx.arc(radius, radius, radius, 0, Math.PI * 2);
                cx.fill();
                if (tint() !== color().tint) return;
                cx.beginPath();
                cx.moveTo(radius * .56, radius);
                cx.lineTo(radius * .88, radius * 1.32);
                cx.lineTo(radius * 1.46, radius * .68);
                cx.lineCap = "round";
                cx.lineJoin = "round";
                cx.lineWidth = radius * .19;
                cx.shadowColor = "#402b5470";
                cx.shadowBlur = 2;
                cx.shadowOffsetY = 1;
                cx.strokeStyle = "#ffffff";
                cx.stroke();
              }} />
            </Button>}
          </Each>
        </View>
      </View>
      <View style={{ gap: 10 }}>
        <View style={{ ...row, justifyContent: "space-between" }}>
          <Text style={{ fontSize: 13, color: c.muted }}>{t("形象", "Avatar")}</Text>
          <Button testID="pick-avatar" disabled={saving()} onPress={() => { void prepare(); }}
            accessibilityLabel={preview() ? t("更换图片", "Change photo") : t("上传图片", "Upload photo")}
            hoverStyle={{ backgroundColor: c.bubble }} style={{ paddingHorizontal: 6, borderRadius: 6, height: 22, justifyContent: "center" }}>
            <Text style={{ color: c.text, fontSize: 13, fontWeight: "500" }}>{preview() ? t("更换图片", "Change photo") : t("＋ 上传图片", "+ Upload photo")}</Text>
          </Button>
        </View>
        <Each of={[animals().slice(0, 3), animals().slice(3)]}>{group =>
          <View style={{ ...row, justifyContent: "space-between" }}>
            <Each of={group()}>{item =>
              <Button testID={selected(item()[0]) ? "selected-" + item()[1] : undefined} selected={selected(item()[0])}
                accessibilityLabel={item()[1]} disabled={saving()} onPress={() => { animal.set(item()[0]); photo.set(""); error.set(""); }}
                hoverStyle={{ backgroundColor: selected(item()[0]) ? c.bubble : c.paper }}
                focusVisibleStyle={{ borderColor: c.accent }}
                style={{ alignItems: "center", justifyContent: "center", width: tile() + 8, height: tile() + 8,
                  borderRadius: 18, borderWidth: 2, borderColor: "transparent",
                  backgroundColor: selected(item()[0]) ? c.bubble : "transparent" }}>
                <Avatar name={item()[1]} mascot={item()[0]} tint={tint()} size={tile() - 8} state="idle" static />
              </Button>}
            </Each>
          </View>}
        </Each>
      </View>
    </Scroll>
    <View style={{ display: source() ? "none" : undefined, flex: 1, backgroundColor: c.sidebar, padding: compact() ? 16 : 28, paddingTop: compact() ? 16 : 50 }}>
      <If when={!source()}><Input testID="identity-name" accessibilityLabel={t("名字", "Name")} value={name()} onChange={e => { name.set(e.value); error.set(""); }} autoFocus placeholder={creating ? t("输入名字", "Enter a name") : p.name}
        onSubmit={() => { if (creating) void save(); }}
        style={{ height: compact() ? 44 : 62, paddingHorizontal: 10, textAlign: "center", fontSize: compact() ? 24 : 32,
          fontWeight: "600", color: c.text, backgroundColor: c.bubble, borderRadius: 10 }} /></If>
      <If when={!expanded() && !short()} else={<View style={{ height: 8 }} />}><View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Avatar id="identity-preview" photo={preview()} name={name()} mascot={animal()} tint={tint()} size={Math.min(compact() ? 122 : creating ? 126 : 160, tile() * 2)} state="idle" />
      </View></If>
      <If when={creating}><AssistantPicker client={p.client} kernel={p.mainKernel ?? ""} expanded={expanded()} saving={saving()}
        expand={expanded.set} change={choice => { engine.set(choice); error.set(""); }} /></If>
      <If when={error()}><Text style={{ fontSize: 13, color: "#d45c54", marginBottom: 8 }}>{localizeError(error())}</Text></If>
      <Button tooltip={creating ? <ActionTip label={action()} shortcut={keys.send} onEscape={dismiss} /> : undefined} accessibilityLabel={action()} disabled={disabled()} onPress={() => { void save(); }}
        style={{ alignItems: "center", justifyContent: "center", opacity: disabled() ? 0.4 : 1, backgroundColor: c.accent, borderRadius: 22, height: 40 }}>
        <Text style={{ color: c.onAccent, fontSize: 15, fontWeight: "500" }}>{saving() ? t("正在保存…", "Saving…") : action()}</Text>
      </Button>
    </View>
    <Button tooltip={<ActionTip label={t("关闭设置", "Close settings")} shortcut={keys.close} onEscape={dismiss} />} accessibilityLabel={t("关闭设置", "Close settings")} disabled={saving()} onPress={p.close} hoverStyle={{ backgroundColor: c.bubble }}
      style={{ display: source() ? "none" : undefined, position: "absolute", right: 10, top: 10, width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ fontSize: 20, color: c.text }}>×</Text>
    </Button>
    <If when={source()}>{path => <AvatarCropper path={path()} busy={saving()} error={localizeError(error())}
      diameter={Math.min(240, width() - 60, height() - 175)} cancel={dismiss} confirm={crop => { void prepare(crop); }} />}</If>
  </Dialog>;
}
