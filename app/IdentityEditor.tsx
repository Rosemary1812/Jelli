import type { Personal } from "personal/native";
import { AssistantPicker, type AssistantChoice } from "./AssistantPicker";
import { marineColors, marinePaint } from "./marine-paint";
import { cleanup, keymap, Canvas, signal, Text, View } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import { Avatar } from "./Avatar";
import type { Mascot } from "./sea-mascots";
import { c, row } from "./palette";

const animals = [
  ["octopus", "章鱼"], ["ray", "鳐鱼"], ["star", "海星"],
  ["moon", "海月水母"], ["bell", "钟形水母"], ["ribbon", "丝带水母"],
] as const;

export function IdentityEditor(p: { client: typeof Personal;
  viewport: { width: number; height: number };
  name: string; mascot: Mascot; tint: string;
  mainKernel?: string;
  save: (name: string, mascot: Mascot, tint: string, engine: AssistantChoice) => Promise<void>;
  close: () => void;
}) {
  const name = signal(p.name), animal = signal<Mascot>(p.mascot), tint = signal(p.tint);
  const saving = signal(false), error = signal("");
  const creating = p.mainKernel !== undefined;
  const title = creating ? "新建 Agent" : "自定义助手";
  const action = creating ? "创建 Agent" : "保存";
  const expanded = signal(false);
  const engine = signal<AssistantChoice>({ engine: "", kernel: p.mainKernel ?? "", model: "", provider: "", overrideModel: false });
  if (creating) cleanup(keymap.bind("escape", () => {
    if (!saving()) expanded() ? expanded.set(false) : p.close();
  }, { when: "always" }));
  const disabled = () => saving() || (creating && !name().trim());
  const compact = () => p.viewport.width < 660;
  const width = () => Math.min(compact() ? 380 : 708, p.viewport.width - 24);
  const height = () => Math.min(compact() ? (creating ? 710 : 620) : 422, p.viewport.height - 24);
  const tile = () => Math.max(36, Math.min(compact() ? 65 : 88, Math.floor((width() - 76) / 3),
    Math.floor((height() - (compact() ? (creating ? 420 : 330) : 215)) / (compact() ? 4 : 2))));
  async function save() {
    if (disabled()) return;
    saving.set(true);
    error.set("");
    try {
      await p.save(name().trim() || p.name, animal(), tint(), engine());
      p.close();
    } catch (e) { error.set(e instanceof Error ? e.message : String(e)); }
    finally { saving.set(false); }
  }
  return <Dialog closeOnEscape={!creating} testID="settings-panel" accessibilityLabel={title} onOpenChange={e => { if (!e.open && !saving()) p.close(); }}
    backdropStyle={{ backgroundColor: "#00000028" }}
    style={{ position: "absolute", left: (p.viewport.width - width()) / 2, top: (p.viewport.height - height()) / 2,
      width: width(), height: height(), flexDirection: compact() ? "column" : "row", borderRadius: 20, overflow: "hidden", backgroundColor: c.card }}>
    <View style={{ width: compact() ? "100%" : 386, padding: compact() ? 16 : 26, gap: compact() ? 10 : 20, alignItems: "stretch", justifyContent: "center" }}>
      <Text style={{ fontSize: 19, fontWeight: "600", color: c.text }}>{title}</Text>
      <View style={{ gap: 10 }}>
        <Text style={{ fontSize: 13, color: c.muted }}>颜色</Text>
        <View style={{ ...row, justifyContent: "space-between", gap: 2 }}>
          <Each of={marineColors}>{color =>
            <Button testID={tint() === color().tint ? "selected-" + color().label : undefined} selected={tint() === color().tint}
              accessibilityLabel={color().label} disabled={saving()} onPress={() => tint.set(color().tint)}
              focusVisibleStyle={{ borderColor: c.accent }}
              style={{ padding: 3, borderWidth: 2, borderRadius: 24, borderColor: "transparent" }}>
              <Canvas style={{ width: compact() ? 28 : 36, height: compact() ? 28 : 36 }} draw={(cx, size) => {
                const radius = size.width / 2;
                cx.fillStyle = marinePaint(cx, color().tint, size.width);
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
        <Text style={{ fontSize: 13, color: c.muted }}>形象</Text>
        <Each of={[animals.slice(0, 3), animals.slice(3)]}>{group =>
          <View style={{ ...row, justifyContent: "space-between" }}>
            <Each of={group()}>{item =>
              <Button testID={animal() === item()[0] ? "selected-" + item()[1] : undefined} selected={animal() === item()[0]}
                accessibilityLabel={item()[1]} disabled={saving()} onPress={() => animal.set(item()[0])}
                hoverStyle={{ backgroundColor: animal() === item()[0] ? c.bubble : c.paper }}
                focusVisibleStyle={{ borderColor: c.accent }}
                style={{ alignItems: "center", justifyContent: "center", width: tile() + 8, height: tile() + 8,
                  borderRadius: 18, borderWidth: 2, borderColor: "transparent",
                  backgroundColor: animal() === item()[0] ? c.bubble : "transparent" }}>
                <Avatar name={item()[1]} mascot={item()[0]} tint={tint()} size={tile() - 8} state="idle" static />
              </Button>}
            </Each>
          </View>}
        </Each>
      </View>
    </View>
    <View style={{ flex: 1, backgroundColor: c.sidebar, padding: compact() ? 16 : 28, paddingTop: compact() ? 16 : 50 }}>
      <Input testID="identity-name" accessibilityLabel="名字" value={name()} onChange={e => { name.set(e.value); error.set(""); }} autoFocus placeholder={creating ? "输入名字" : p.name}
        onSubmit={() => { if (creating) void save(); }}
        style={{ height: compact() ? 44 : 62, paddingHorizontal: 10, textAlign: "center", fontSize: compact() ? 24 : 32,
          fontWeight: "600", color: c.text, backgroundColor: c.bubble, borderRadius: 10 }} />
      <If when={!expanded()}><View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Avatar id="identity-preview" name={name()} mascot={animal()} tint={tint()} size={Math.min(compact() ? 122 : creating ? 126 : 160, tile() * 2)} state="idle" />
      </View></If>
      <If when={creating}><AssistantPicker client={p.client} kernel={p.mainKernel ?? ""} expanded={expanded()} saving={saving()}
        expand={expanded.set} change={choice => { engine.set(choice); error.set(""); }} /></If>
      <If when={error()}><Text style={{ fontSize: 13, color: "#d45c54", marginBottom: 8 }}>{error()}</Text></If>
      <Button accessibilityLabel={action} disabled={disabled()} onPress={() => { void save(); }}
        style={{ alignItems: "center", justifyContent: "center", opacity: disabled() ? 0.4 : 1, backgroundColor: creating ? "#3257cf" : c.text, borderRadius: 22, height: 40 }}>
        <Text style={{ color: creating ? "#ffffff" : c.card, fontSize: 15, fontWeight: "500" }}>{saving() ? "正在保存…" : action}</Text>
      </Button>
    </View>
    <Button accessibilityLabel="关闭设置" disabled={saving()} onPress={p.close} hoverStyle={{ backgroundColor: c.bubble }}
      style={{ position: "absolute", right: 10, top: 10, width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ fontSize: 20, color: c.text }}>×</Text>
    </Button>
  </Dialog>;
}
