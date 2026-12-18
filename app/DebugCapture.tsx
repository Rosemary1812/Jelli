import { signal, Storage, View } from "nsh";
import type { Personal } from "personal/native";
import { avatarLabels, avatarState } from "./avatar-state";
import { Note, SettingButton } from "./SettingsControls";
import { row } from "./palette";

type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
const key = "debug.layout.v1";

// Store only layout cues. Never serialize a snapshot, raw text, IDs, paths or engine errors.
export function captureLayout(state: Snapshot) {
  return {
    avatar: avatarState(state),
    tasks: state.tasks.slice(-12).map(t => t.status),
    messages: state.messages.slice(-12).map(m => ({
      user: m.role === "user", status: m.status,
      length: Math.min(240, m.text.length),
      files: m.content.filter(part => part.kind === "files").length,
    })),
  };
}

export function DebugCapture(p: { snapshot: () => Snapshot | null }) {
  const saved = signal<ReturnType<typeof captureLayout> | null>(null);
  const busy = signal(true), error = signal("");
  async function update(action: "load" | "save" | "delete") {
    busy.set(true);
    error.set("");
    try {
      if (action === "load") {
        const raw = await Storage.getItem(key);
        if (raw) saved.set(JSON.parse(raw));
      } else {
        const state = p.snapshot();
        if (action === "save" && !state) return;
        const value = action === "save" && state ? captureLayout(state) : null;
        await Storage.setItem(key, value ? JSON.stringify(value) : "");
        saved.set(value);
      }
    } catch { error.set("无法读写本机样本"); }
    finally { busy.set(false); }
  }
  void update("load");
  return <View style={{ gap: 12 }}>
    <Note text="仅保留最近 12 条消息的布局信息和最近 12 项任务的状态。仅统计正文长度，最多 240 字。样本保存在本机，关闭调试后仍保留。" />
    <View style={row}>
      <SettingButton label={saved() ? "用当前会话覆盖" : "保存当前会话布局"} disabled={busy() || !p.snapshot()} onPress={() => { void update("save"); }} />
      <SettingButton label="删除样本" disabled={busy() || !saved()} onPress={() => { void update("delete"); }} />
    </View>
    <If when={error()}><Note error text={error()} /></If>
    <If when={saved()}>
      <Note text={`助手状态 · ${avatarLabels[saved()?.avatar ?? "idle"]}    消息 ${saved()?.messages.length} 条    任务 ${saved()?.tasks.length} 项`} />
      <Note text={saved()?.tasks.join(" · ") || "无任务"} />
      <Each of={saved()?.messages ?? []}>{m => <Note text={`${m().user ? "用户" : "助手"} · ${m().status} · ${m().length} 字 · ${m().files} 组附件`} />}</Each>
    </If>
  </View>;
}
