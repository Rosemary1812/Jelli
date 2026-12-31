import icon from "./assets/icon.png";
import { mount, signal, View, Text } from "nsh";
import { Button } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import { Avatar } from "./Avatar";
import { avatarLabels, type AvatarState } from "./avatar-state";

const states: AvatarState[] = ["idle", "thinking", "responding", "sending", "queued", "waiting", "failed", "interrupted", "working"];
function Preview() {
  const state = signal<AvatarState>("idle"), still = signal(false);
  const window = currentWindow(); window.set({ title: "Jelli 头像动画 · 测试" }); window.focus();
  return <View style={{ flex: 1, padding: 30, gap: 24, alignItems: "center", backgroundColor: "#faf9f7" }}>
    <Text style={{ fontSize: 18, color: "#262529" }}>状态动画预览（测试界面）</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 24 }}>
      <Avatar size={160} state={state()} static={still()} id="preview-avatar" />
      <Avatar size={48} pauseIdle state={state()} static={still()} id="preview-roster" mascot="ray" />
      <Avatar size={160} state={state()} static={still()} id="preview-custom" photo={icon.url} />
    </View>
    <Text style={{ fontSize: 15 }}>{avatarLabels[state()]}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 14 }}>
      <Each of={states}>{item => <Button testID={`select-${item()}`} onPress={() => { window.focus(); state.set(item()); }} style={{ padding: 10, borderRadius: 14, backgroundColor: state() === item() ? "#dbe6ff" : "#ffffff" }}><View style={{ alignItems: "center", gap: 8 }}><Avatar size={56} state={item()} static={still()} id={`sample-${item()}`} /><Text style={{ fontSize: 12 }}>{avatarLabels[item()]}</Text></View></Button>}</Each>
    </View>
    <Button testID="toggle-motion" onPress={() => { window.focus(); still.set(!still()); }} style={{ padding: 10 }}><Text>{still() ? "恢复动画" : "静态预览"}</Text></Button>
  </View>;
}
mount(Preview);
