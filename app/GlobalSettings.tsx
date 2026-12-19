import { language, localizeError, t, type Language } from "./i18n";
import type { Personal } from "personal/native";
import { DeveloperSettings, type createDeveloperTools } from "./DeveloperTools";
import { Scroll, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Button, Dialog, Switch } from "nsh/base";
import manifest from "./nsh.json";
import { c, dark, row } from "./palette";
import { Note, selectionShadow, SettingButton, SettingSegment } from "./SettingsControls";
import { LocalEngines } from "./LocalEngines";
import { LocalUsage } from "./LocalUsage";

const sections = [
  { id: "general", label: () => t("通用", "General") }, { id: "engines", label: () => t("本机引擎", "Local engines") },
  { id: "usage", label: () => t("用量", "Usage") }, { id: "shortcuts", label: () => t("快捷键", "Shortcuts") },
  { id: "experiments", label: () => t("实验性功能", "Experiments") }, { id: "about", label: () => t("关于", "About") }, { id: "developer", label: () => t("开发者", "Developer") },
] as const;
type Section = typeof sections[number]["id"];
type Appearance = "system" | "light" | "dark";
const appearances = [{ value: "system", label: () => t("跟随系统", "System") }, { value: "light", label: () => t("浅色", "Light") }, { value: "dark", label: () => t("深色", "Dark") }] as const;
const sendModes = [{ value: "steer", label: () => t("立即引导", "Steer") }, { value: "queue", label: () => t("排队发送", "Queue") }] as const;
type SendMode = typeof sendModes[number]["value"];
const sizes = [{ value: 14, label: () => t("小", "Small") }, { value: 16, label: () => t("标准", "Default") }, { value: 19, label: () => t("大", "Large") }] as const;

export function createGlobalSettings(simulated = false) {
  const section = signal<Section | null>(null), error = signal("");
  const appearance = signal<Appearance>("system"), fontSize = signal<number>(16);
  const changingAppearance = signal(false), changingSize = signal(false);
  const sendMode = signal<SendMode>("steer"), changingMode = signal(false);
  const changingLanguage = signal(false);
  const languageReady = simulated ? Promise.resolve() : Storage.getItem("uiLanguage").then(value => {
    if (value === "en" || value === "zh-CN" || value === "system") language.set(value);
  }).catch(() => error.set(t("无法读取界面语言", "Could not load language")));
  const modeReady = Storage.getItem("chatSendMode").then(value => {
    if (value === "queue") sendMode.set(value);
  }).catch(() => error.set(t("无法读取发送方式", "Could not load send mode")));
  let returnTo: (() => void) | undefined;
  let appearanceTouched = false, sizeTouched = false;
  void Storage.getItem("appearance").then(value => {
    if (!appearanceTouched && (value === "system" || value === "light" || value === "dark")) {
      appearance.set(value); if (!simulated) setColorScheme(value);
    }
  }).catch(() => error.set(t("无法读取外观设置", "Could not load appearance")));
  void Storage.getItem("chatFontSize").then(value => {
    const saved = sizes.find(size => String(size.value) === value);
    if (!sizeTouched && saved) fontSize.set(saved.value);
  }).catch(() => error.set(t("无法读取聊天字号", "Could not load text size")));
  return {
    section, error, appearance, fontSize, changingAppearance, changingSize,
    sendMode, changingMode, modeReady,
    changingLanguage,
    async chooseLanguage(value: Language) {
      if (changingLanguage()) return;
      if (simulated) { error.set(t("请在主窗口切换界面语言。", "Change language in the main window.")); return; }
      changingLanguage.set(true);
      await languageReady;
      error.set("");
      try {
        await Storage.setItem("uiLanguage", value);
        language.set(value);
      } catch { error.set(t("无法保存界面语言，请重试", "Could not save language. Try again.")); }
      finally { changingLanguage.set(false); }
    },
    async chooseMode(value: SendMode) {
      if (changingMode()) return;
      changingMode.set(true);
      await modeReady;
      error.set("");
      try { if (!simulated) await Storage.setItem("chatSendMode", value); sendMode.set(value); }
      catch { error.set(t("无法保存发送方式，请重试", "Could not save send mode. Try again.")); }
      finally { changingMode.set(false); }
    },
    open(target: Section = "general", onReturn?: () => void) { returnTo = onReturn; section.set(target); },
    close() { if (!section()) return; section.set(null); const back = returnTo; returnTo = undefined; back?.(); },
    async chooseAppearance(value: Appearance) {
      if (changingAppearance()) return;
      if (simulated) { error.set(t("外观由主窗口控制，请在主窗口切换。", "Change appearance in the main window.")); return; }
      appearanceTouched = true; changingAppearance.set(true); error.set("");
      try { await Storage.setItem("appearance", value); appearance.set(value); setColorScheme(value); }
      catch { error.set(t("无法保存外观设置，请重试", "Could not save appearance. Try again.")); }
      finally { changingAppearance.set(false); }
    },
    async chooseSize(value: number) {
      if (changingSize()) return;
      sizeTouched = true; changingSize.set(true); error.set("");
      try { if (!simulated) await Storage.setItem("chatFontSize", String(value)); fontSize.set(value); }
      catch { error.set(t("无法保存聊天字号，请重试", "Could not save text size. Try again.")); }
      finally { changingSize.set(false); }
    },
  };
}

export function GlobalSettings(p: { channelEnabled: boolean; setChannelEnabled: (enabled: boolean) => Promise<void>; client: typeof Personal; developer: ReturnType<typeof createDeveloperTools>; settings: ReturnType<typeof createGlobalSettings>; viewport: { width: number; height: number } }) {
  const s = p.settings;
  const savingChannel = signal(false);
  async function toggleChannel(enabled: boolean) {
    if (savingChannel()) return;
    savingChannel.set(true);
    s.error.set("");
    try { await p.setChannelEnabled(enabled); }
    catch (error) { s.error.set(String(error)); }
    finally { savingChannel.set(false); }
  }
  const width = () => Math.min(764, p.viewport.width - 24);
  const height = () => Math.min(480, p.viewport.height - 28);
  const segments = () => ({ ...row, flexWrap: "wrap" as const, alignSelf: "flex-start" as const, backgroundColor: c.well, borderRadius: 11, padding: 3, gap: 0 });
  const compact = () => width() < 580;
  return <Dialog testID="app-settings" accessibilityLabel={t("水母设置", "Jelli settings")} onOpenChange={e => { if (!e.open) s.close(); }}
    backdropStyle={{ backgroundColor: "#00000030" }}
    style={{ position: "absolute", top: (p.viewport.height - height()) / 2, left: (p.viewport.width - width()) / 2,
      width: width(), height: height(), padding: 12, gap: 12, flexDirection: compact() ? "column" : "row", borderRadius: 18, backgroundColor: c.card }}>
    <View style={{ width: compact() ? "100%" : 166, backgroundColor: c.sidebar, padding: 8, gap: 4, borderRadius: 12 }}>
      <If when={!compact()}><Text style={{ padding: 10, marginBottom: 8, fontSize: 18, fontWeight: "600", color: c.text }}>{t("水母设置", "Jelli settings")}</Text></If>
      <View style={{ flexDirection: compact() ? "row" : "column", flexWrap: compact() ? "wrap" : "nowrap", gap: 3 }}>
        <Each of={[...sections]}>{item => <Button accessibilityLabel={item().label()} testID={`settings-tab-${item().id}`}
          onPress={() => s.section.set(item().id)} hoverStyle={{ backgroundColor: s.section() === item().id ? c.lift : c.well }}
          style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 9, backgroundColor: s.section() === item().id ? c.lift : "transparent",
            boxShadow: s.section() === item().id ? selectionShadow() : "none" }}>
          <Text style={{ fontSize: 14, fontWeight: s.section() === item().id ? "500" : "400", color: s.section() === item().id ? c.text : c.muted }}>{item().label()}</Text>
        </Button>}</Each>
      </View>
    </View>
    <View style={{ flex: 1, gap: 14, paddingHorizontal: compact() ? 4 : 12, paddingVertical: 8 }}>
      <View style={row}><Text style={{ flex: 1, fontSize: 22, fontWeight: "600", color: c.text }}>{sections.find(item => item.id === s.section())?.label()}</Text>
        <SettingButton label={t("关闭应用设置", "Close settings")} text="×" onPress={s.close} /></View>
      <If when={s.error()}><Note error text={localizeError(s.error())} /></If>
      <If when={s.section() === "engines"}><LocalEngines client={p.client} /></If>
      <If when={s.section() === "usage"}><LocalUsage client={p.client} /></If>
      <If when={s.section() === "general"}><Scroll style={{ flex: 1 }} contentStyle={{ gap: 14 }}>
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("界面语言", "Language")}</Text>
          <View style={segments()}><Each of={["system", "zh-CN", "en"] as Language[]}>{value =>
            <SettingSegment id={`language-${value()}`} label={value() === "system" ? t("跟随系统语言", "Use system language") : value() === "en" ? "English" : "简体中文"}
              text={value() === "system" ? t("跟随系统", "System") : undefined}
              selected={language() === value()} disabled={s.changingLanguage()} onPress={() => { void s.chooseLanguage(value()); }} />
          }</Each></View>
        </View>
        <View style={{ gap: 8 }}><Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("外观", "Appearance")}</Text>
          <View style={segments()}><Each of={[...appearances]}>{item => <SettingSegment label={item().label()} selected={s.appearance() === item().value} disabled={s.changingAppearance()} onPress={() => { void s.chooseAppearance(item().value); }} />}</Each></View></View>
        <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 15, gap: 6 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("聊天字号", "Chat text size")}</Text>
          <View style={segments()}><Each of={[...sizes]}>{item => <SettingSegment id={`chat-font-${item().value}`} label={t(`${item().label()}字号`, `${item().label()} text`)} text={item().label()} selected={s.fontSize() === item().value} disabled={s.changingSize()} onPress={() => { void s.chooseSize(item().value); }} />}</Each></View>
          <Text testID="font-preview" style={{ padding: 10, fontSize: s.fontSize(), lineHeight: s.fontSize() + 6, color: c.text, backgroundColor: c.paper, borderRadius: 8 }}>{t("今天，想一起处理什么？", "What would you like to work on today?")}</Text></View>
        <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 15, gap: 6 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("Agent 工作时发送消息", "Messages sent while an agent is busy")}</Text>
          <View style={segments()}><Each of={[...sendModes]}>{item => <SettingSegment id={`chat-mode-${item().value}`} label={item().label()}
            selected={s.sendMode() === item().value} disabled={s.changingMode()} onPress={() => { void s.chooseMode(item().value); }} />}</Each></View>
        </View>
      </Scroll></If>
      <If when={s.section() === "experiments"}>
        <View style={{ ...row, gap: 18, paddingVertical: 8 }}>
          <View style={{ flex: 1, gap: 6 }}>
            <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("请示频道", "Requests")}</Text>
            <Note text={t("在侧栏集中查看和回复多个 Agent 的请示。关闭后保留频道记录。", "Review and reply to agent requests in the sidebar. Turning this off keeps the history.")} />
          </View>
          <Switch testID="channel-switch" accessibilityLabel={p.channelEnabled ? t("关闭请示频道", "Disable requests") : t("开启请示频道", "Enable requests")}
            checked={p.channelEnabled} disabled={savingChannel()} onChange={e => { void toggleChannel(e.checked); }}
            hitSlop={5} style={{ padding: 2, borderRadius: 12 }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
            trackStyle={{ width: 32, height: 20, borderRadius: 10, backgroundColor: p.channelEnabled ? "#187ff8" : dark() ? "#63666d" : "#dedede" }}
            thumbStyle={{ position: "absolute", top: 2, left: p.channelEnabled ? 14 : 2, width: 16, height: 16, borderRadius: 8, backgroundColor: "#ffffff", boxShadow: "0 0.5px 1.6px rgba(0,0,0,0.12)" }} />
        </View>
      </If>
      <If when={s.section() === "shortcuts"}><Scroll style={{ flex: 1 }}><Each of={[
        { action: t("搜索 Agent", "Search agents"), keys: "⌘ K" }, { action: t("打开首个搜索结果", "Open first result"), keys: "Return" },
        { action: t("发送消息", "Send message"), keys: "Return" }, { action: t("关闭搜索、引用回复或事项面板", "Close search, thread or task panel"), keys: "Esc" },
      ]}>{item => <View style={{ ...row, paddingVertical: 12, borderBottomWidth: 1, borderColor: c.line }}><Text style={{ flex: 1, color: c.text, fontSize: 14 }}>{item().action}</Text><Text style={{ color: c.muted, fontSize: 13 }}>{item().keys}</Text></View>}</Each></Scroll></If>
      <If when={s.section() === "developer"}><DeveloperSettings tools={p.developer} close={s.close} /></If>
      <If when={s.section() === "about"}><View style={{ gap: 8 }}><Text style={{ fontSize: 20, fontWeight: "600", color: c.text }}>{t("Jelli · 水母", "Jelli")}</Text>
        <Note text={t(`版本 ${manifest.version}`, `Version ${manifest.version}`)} /><Note text={t("与本机 Agent 聊天，管理它们的任务和记忆。", "Chat with local agents and manage their tasks and memories.")} /></View></If>
    </View>
  </Dialog>;
}
