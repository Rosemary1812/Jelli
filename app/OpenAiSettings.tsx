import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { Jelli } from "jelli/native";
import { t } from "./i18n";
import { c, row } from "./palette";
import { Note, SettingButton } from "./SettingsControls";

export function OpenAiSettings(p: { client: typeof Jelli }) {
  const key = signal(""), configured = signal(false), confirming = signal(false);
  const busy = signal(false), error = signal(""), notice = signal("");
  let active = true;
  cleanup(() => { active = false; key.set(""); });

  async function change(action: "read" | "save" | "remove") {
    if (busy() || (action === "save" && !key().trim())) return;
    busy.set(true); error.set(""); notice.set("");
    try {
      if (action === "read") {
        const saved = await p.client.hasOpenAiKey();
        if (active) configured.set(saved);
        return;
      }
      if (action === "save") await p.client.saveOpenAiKey(key().trim());
      else await p.client.removeOpenAiKey();
      if (!active) return;
      configured.set(action === "save");
      key.set(""); confirming.set(false);
      notice.set(action === "save"
        ? t("已保存到本机，尚未联网验证。", "Saved on this device. The key hasn’t been verified online.")
        : t("已移除本机保存的密钥。", "Key removed from this device."));
    } catch {
      if (active) error.set(action === "read" ? t("无法读取密钥状态，请重新打开设置。", "Could not check the key status. Reopen settings.")
        : action === "save" ? t("无法保存，请检查 OpenAI API Key 后重试。", "Could not save. Check your OpenAI API key and try again.")
        : t("无法移除密钥，请重试。", "Could not remove the key. Try again."));
    } finally { if (active) busy.set(false); }
  }
  void change("read");

  return <Scroll style={{ flex: 1 }} contentStyle={{ gap: 16 }}>
    <Note text={t("Codex 默认沿用本机登录，无需填写 API Key。", "Codex uses your local sign-in by default. No API key is needed.")} />
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 15, fontWeight: "600", color: c.text }}>{t("API Key（可选）", "API key (optional)")}</Text>
      <Note text={t("如需通过 Pi 使用 OpenAI API，请先安装 Pi。密钥单独保存在本机。保存后，在引擎列表中选择 OpenAI API。",
        "To use the OpenAI API through Pi, install Pi first. Your key is saved separately on this device. Then select OpenAI API in the engine list.")} />
      <Input testID="openai-key" accessibilityLabel="OpenAI API Key" masked autoCapitalize="none" autoCorrect={false} autoComplete="off"
        readonly={busy() || confirming()} value={key()} placeholder={configured() ? t("已保存，输入新密钥以替换", "Saved. Enter a new key to replace it") : t("输入 OpenAI API Key", "Enter your OpenAI API key")}
        onChange={e => { key.set(e.value); notice.set(""); error.set(""); }}
        style={{ height: 36, color: c.text, backgroundColor: c.bubble, paddingHorizontal: 10, borderRadius: 7, fontSize: 13 }} />
      <If when={error()}><Note error text={error()} /></If>
      <If when={notice()}><Note text={notice()} /></If>
      <If when={confirming()}><Note text={t("移除后，使用此密钥的 Agent 将无法继续调用 OpenAI API。", "Agents using this key will lose access to the OpenAI API.")} /></If>
      <View style={{ ...row, justifyContent: "flex-end", flexWrap: "wrap", gap: 8 }}>
        <If when={!confirming()}>
          <If when={configured()}><SettingButton id="openai-remove" label={t("移除密钥", "Remove key")} disabled={busy()}
            onPress={() => { notice.set(""); error.set(""); confirming.set(true); }} /></If>
          <SettingButton id="openai-save" label={configured() ? t("更新密钥", "Update key") : t("保存密钥", "Save key")}
            selected disabled={busy() || !key().trim()} onPress={() => { void change("save"); }} />
        </If>
        <If when={confirming()}>
          <SettingButton label={t("取消", "Cancel")} disabled={busy()} onPress={() => { error.set(""); confirming.set(false); }} />
          <SettingButton id="openai-confirm-remove" label={t("确认移除", "Confirm removal")} selected disabled={busy()} onPress={() => { void change("remove"); }} />
        </If>
      </View>
    </View>
  </Scroll>;
}
