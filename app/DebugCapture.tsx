import { t } from "./i18n";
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
  const busy = signal(true), failed = signal(false);
  async function update(action: "load" | "save" | "delete") {
    busy.set(true);
    failed.set(false);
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
    } catch { failed.set(true); }
    finally { busy.set(false); }
  }
  void update("load");
  return <View style={{ gap: 12 }}>
    <Note text={t("仅保留最近 12 条消息的布局信息和最近 12 项任务的状态。仅统计正文长度，最多 240 字。样本保存在本机，关闭调试后仍保留。", "Save layout details for the last 12 messages and the status of the last 12 tasks. Only text length is recorded, up to 240 characters. The sample stays on this device after debugging is turned off.")} />
    <View style={row}>
      <SettingButton label={saved() ? t("用当前会话覆盖", "Replace with current chat") : t("保存当前会话布局", "Save chat layout")} disabled={busy() || !p.snapshot()} onPress={() => { void update("save"); }} />
      <SettingButton label={t("删除样本", "Delete sample")} disabled={busy() || !saved()} onPress={() => { void update("delete"); }} />
    </View>
    <If when={failed()}><Note error text={t("无法读写本机样本", "Could not read or write the local sample.")} /></If>
    <If when={saved()}>
      <Note text={t(`助手状态 · ${avatarLabels[saved()?.avatar ?? "idle"]}    消息 ${saved()?.messages.length} 条    任务 ${saved()?.tasks.length} 项`, `Agent · ${saved()?.avatar}    Messages · ${saved()?.messages.length}    Tasks · ${saved()?.tasks.length}`)} />
      <Note text={saved()?.tasks.join(" · ") || t("无任务", "No tasks")} />
      <Each of={saved()?.messages ?? []}>{m => <Note text={t(`${m().user ? "用户" : "助手"} · ${m().status} · ${m().length} 字 · ${m().files} 组附件`, `${m().user ? "User" : "Agent"} · ${m().status} · ${m().length} chars · Attachment groups: ${m().files}`)} />}</Each>
    </If>
  </View>;
}
