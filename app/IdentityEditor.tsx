import { marinePaint } from "./marine-paint";
import { Canvas, signal, Text, View } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import { Avatar } from "./Avatar";
import { mascots, type Mascot } from "./sea-mascots";
import { c, row } from "./palette";

const animals = [
  ["octopus", "章鱼"], ["ray", "鳐鱼"], ["star", "海星"],
  ["moon", "海月水母"], ["bell", "钟形水母"], ["ribbon", "丝带水母"],
] as const;
const colors = [
  ["珊瑚", mascots.octopus.fill], ["蜜糖", mascots.star.fill], ["薄荷", mascots.bell.fill],
  ["海蓝", mascots.ray.fill], ["香芋", mascots.moon.fill], ["樱粉", mascots.ribbon.fill],
] as const;

export function IdentityEditor(p: {
  viewport: { width: number; height: number };
  name: string; mascot: Mascot; tint: string;
  save: (name: string, mascot: Mascot, tint: string) => Promise<void>;
  close: () => void;
}) {
  const name = signal(p.name), animal = signal<Mascot>(p.mascot), tint = signal(p.tint);
  const saving = signal(false), error = signal("");
  const compact = () => p.viewport.width < 660;
  const width = () => Math.min(compact() ? 380 : 708, p.viewport.width - 24);
  const height = () => Math.min(compact() ? 620 : 422, p.viewport.height - 24);
  const tile = () => Math.max(36, Math.min(compact() ? 65 : 88, Math.floor((width() - 76) / 3),
    Math.floor((height() - (compact() ? 330 : 215)) / (compact() ? 4 : 2))));
  async function save() {
    if (saving()) return;
    saving.set(true);
    error.set("");
    try {
      await p.save(name().trim() || p.name, animal(), tint());
      p.close();
    } catch (e) { error.set(String(e)); }
    finally { saving.set(false); }
  }
  return <Dialog testID="settings-panel" accessibilityLabel="自定义助手" onOpenChange={e => { if (!e.open && !saving()) p.close(); }}
    backdropStyle={{ backgroundColor: "#00000028" }}
    style={{ position: "absolute", left: (p.viewport.width - width()) / 2, top: (p.viewport.height - height()) / 2,
      width: width(), height: height(), flexDirection: compact() ? "column" : "row", borderRadius: 20, overflow: "hidden", backgroundColor: c.card }}>
    <View style={{ width: compact() ? "100%" : 386, padding: compact() ? 16 : 26, gap: compact() ? 10 : 20, alignItems: "stretch", justifyContent: "center" }}>
      <Text style={{ fontSize: 19, fontWeight: "600", color: c.text }}>自定义助手</Text>
      <View style={{ gap: 10 }}>
        <Text style={{ fontSize: 13, color: c.muted }}>颜色</Text>
        <View style={{ ...row, justifyContent: "space-between", gap: 2 }}>
          <Each of={colors}>{color =>
            <Button testID={tint() === color()[1] ? "selected-" + color()[0] : undefined} selected={tint() === color()[1]}
              accessibilityLabel={color()[0]} disabled={saving()} onPress={() => tint.set(color()[1])}
              style={{ padding: 3, borderWidth: 2, borderRadius: 24, borderColor: tint() === color()[1] ? c.text : "transparent" }}>
              <Canvas style={{ width: compact() ? 28 : 36, height: compact() ? 28 : 36 }} draw={(cx, size) => {
                const radius = size.width / 2;
                cx.fillStyle = marinePaint(cx, color()[1], size.width);
                cx.beginPath();
                cx.arc(radius, radius, radius, 0, Math.PI * 2);
                cx.fill();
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
                hoverStyle={{ backgroundColor: c.paper }}
                style={{ alignItems: "center", justifyContent: "center", width: tile() + 8, height: tile() + 8,
                  borderRadius: 18, borderWidth: 2, borderColor: animal() === item()[0] ? c.text : "transparent" }}>
                <Avatar name={item()[1]} mascot={item()[0]} tint={tint()} size={tile() - 8} state="idle" static />
              </Button>}
            </Each>
          </View>}
        </Each>
      </View>
    </View>
    <View style={{ flex: 1, backgroundColor: c.sidebar, padding: compact() ? 16 : 28, paddingTop: compact() ? 16 : 50 }}>
      <Input testID="identity-name" accessibilityLabel="名字" value={name()} onChange={e => name.set(e.value)} autoFocus placeholder={p.name}
        style={{ height: compact() ? 44 : 62, paddingHorizontal: 10, textAlign: "center", fontSize: compact() ? 24 : 32,
          fontWeight: "600", color: c.text, backgroundColor: c.bubble, borderRadius: 10 }} />
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Avatar id="identity-preview" name={name()} mascot={animal()} tint={tint()} size={Math.min(compact() ? 122 : 160, tile() * 2)} state="idle" />
      </View>
      <If when={error()}><Text style={{ fontSize: 13, color: "#d45c54", marginBottom: 8 }}>{error()}</Text></If>
      <Button accessibilityLabel="保存" disabled={saving()} onPress={() => { void save(); }}
        style={{ alignItems: "center", justifyContent: "center", backgroundColor: c.text, borderRadius: 22, height: 40 }}>
        <Text style={{ color: c.card, fontSize: 15, fontWeight: "500" }}>{saving() ? "正在保存…" : "保存"}</Text>
      </Button>
    </View>
    <Button accessibilityLabel="关闭设置" disabled={saving()} onPress={p.close} hoverStyle={{ backgroundColor: c.bubble }}
      style={{ position: "absolute", right: 10, top: 10, width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ fontSize: 20, color: c.text }}>×</Text>
    </Button>
  </Dialog>;
}
