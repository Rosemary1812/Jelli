import type { TracePress } from "./interaction";
import { permissionChoices } from "./permissions";
import { language, localizeError, t, type Language } from "./i18n";
import type { Jelli } from "jelli/native";
import { DeveloperSettings, type createDeveloperTools } from "./DeveloperTools";
import { Scroll, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import manifest from "./nsh.json";
import { c, row } from "./palette";
import { Note, selectionShadow, SettingButton, SettingSegment, SettingSwitch } from "./SettingsControls";
import { Keycaps, keys } from "./Shortcuts";
import { LocalEngines } from "./LocalEngines";

const sections = [
  { id: "general", label: () => t("通用", "General") }, { id: "engines", label: () => t("本机引擎", "Local engines") },
  { id: "shortcuts", label: () => t("快捷键", "Shortcuts") },
  { id: "experiments", label: () => t("实验性功能", "Experiments") }, { id: "about", label: () => t("关于", "About") },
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

export function GlobalSettings(p: { press: TracePress; defaultAgentPermission: string; setDefaultAgentPermission: (mode: string) => Promise<void>; channelEnabled: boolean; setChannelEnabled: (enabled: boolean) => Promise<void>; client: typeof Jelli; developer: ReturnType<typeof createDeveloperTools>; settings: ReturnType<typeof createGlobalSettings>; viewport: { width: number; height: number } }) {
  const s = p.settings;
  const savingPermission = signal(false);
  async function choosePermission(mode: string) {
    if (savingPermission() || mode === p.defaultAgentPermission) return;
    savingPermission.set(true);
    s.error.set("");
    try { await p.setDefaultAgentPermission(mode); }
    catch (error) { s.error.set(String(error)); }
    finally { savingPermission.set(false); }
  }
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
  const height = () => Math.min(s.section() === "engines" ? 640 : s.section() === "general" ? 590 : 480, p.viewport.height - 28);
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
          onPress={() => p.press("settings", () => s.section.set(item().id))} hoverStyle={{ backgroundColor: s.section() === item().id ? c.lift : c.well }}
          style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 9, backgroundColor: s.section() === item().id ? c.lift : "transparent",
            boxShadow: s.section() === item().id ? selectionShadow() : "none" }}>
          <Text style={{ fontSize: 14, fontWeight: s.section() === item().id ? "500" : "400", color: s.section() === item().id ? c.text : c.muted }}>{item().label()}</Text>
        </Button>}</Each>
      </View>
    </View>
    <View style={{ flex: 1, gap: 14, paddingHorizontal: compact() ? 4 : 12, paddingVertical: 8 }}>
      <View style={row}><Text style={{ flex: 1, fontSize: 22, fontWeight: "600", color: c.text }}>{sections.find(item => item.id === s.section())?.label()}</Text>
        <SettingButton label={t("关闭应用设置", "Close settings")} text="×" closesPanel onPress={() => p.press("settings", s.close)} /></View>
      <If when={s.error()}><Note error text={localizeError(s.error())} /></If>
      <If when={s.section() === "engines"}><LocalEngines client={p.client} /></If>
      <If when={s.section() === "general"}><Scroll style={{ flex: 1 }} contentStyle={{ gap: 14 }}>
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("界面语言", "Language")}</Text>
          <View style={segments()}><Each of={["system", "zh-CN", "en"] as Language[]}>{value =>
            <SettingSegment id={`language-${value()}`} label={value() === "system" ? t("跟随系统语言", "Use system language") : value() === "en" ? "English" : "简体中文"}
              text={value() === "system" ? t("跟随系统", "System") : undefined}
              selected={language() === value()} disabled={s.changingLanguage()} onPress={() => p.press("settings", () => { void s.chooseLanguage(value()); })} />
          }</Each></View>
        </View>
        <View style={{ gap: 8 }}><Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("外观", "Appearance")}</Text>
          <View style={segments()}><Each of={[...appearances]}>{item => <SettingSegment label={item().label()} selected={s.appearance() === item().value} disabled={s.changingAppearance()} onPress={() => p.press("settings", () => { void s.chooseAppearance(item().value); })} />}</Each></View></View>
        <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 15, gap: 6 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("聊天字号", "Chat text size")}</Text>
          <View style={segments()}><Each of={[...sizes]}>{item => <SettingSegment id={`chat-font-${item().value}`} label={t(`${item().label()}字号`, `${item().label()} text`)} text={item().label()} selected={s.fontSize() === item().value} disabled={s.changingSize()} onPress={() => p.press("settings", () => { void s.chooseSize(item().value); })} />}</Each></View>
          <Text testID="font-preview" style={{ padding: 10, fontSize: s.fontSize(), lineHeight: s.fontSize() + 6, color: c.text, backgroundColor: c.paper, borderRadius: 8 }}>{t("今天，想一起处理什么？", "What would you like to work on today?")}</Text></View>
        <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 15, gap: 6 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("Agent 工作时发送消息", "Messages sent while an agent is busy")}</Text>
          <View style={segments()}><Each of={[...sendModes]}>{item => <SettingSegment id={`chat-mode-${item().value}`} label={item().label()}
            selected={s.sendMode() === item().value} disabled={s.changingMode()} onPress={() => p.press("settings", () => { void s.chooseMode(item().value); })} />}</Each></View>
        </View>
        <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 15, gap: 6 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("新建 Agent 的默认权限", "Default permissions for new agents")}</Text>
          <View style={segments()}><Each of={permissionChoices().slice()}>{choice =>
            <SettingSegment id={`default-permission-${choice().mode}`} label={choice().label}
              selected={p.defaultAgentPermission === choice().mode} disabled={savingPermission()}
              onPress={() => p.press("settings", () => { void choosePermission(choice().mode); })} />
          }</Each></View>
          <Note text={p.defaultAgentPermission === "full"
            ? t("新 Agent 默认获得完全访问权限。代建时可单独指定权限，不影响已有 Agent。", "New agents get full access by default. A creating agent can request a different mode. Existing agents are unaffected.")
            : t("代建时可单独指定权限，未指定时使用此设置。不影响已有 Agent。", "Agents can request a different mode when creating another agent. Existing agents are unaffected.")} />
        </View>
      </Scroll></If>
      <If when={s.section() === "experiments"}>
        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10 }}>
          <View style={{ ...row, gap: 18, paddingVertical: 8 }}>
            <View style={{ flex: 1, gap: 6 }}>
              <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("请示频道", "Requests")}</Text>
              <Note text={t("在侧栏集中查看和回复多个 Agent 的请示。关闭后保留频道记录。", "Review and reply to agent requests in the sidebar. Turning this off keeps the history.")} />
            </View>
            <SettingSwitch id="channel-switch" label={p.channelEnabled ? t("关闭请示频道", "Disable requests") : t("开启请示频道", "Enable requests")}
              checked={p.channelEnabled} disabled={savingChannel()} change={enabled => p.press("channel", () => { void toggleChannel(enabled); })} />
          </View>
          <DeveloperSettings tools={p.developer} close={s.close} />
        </Scroll>
      </If>
      <If when={s.section() === "about"}><View style={{ gap: 8 }}><Text style={{ fontSize: 20, fontWeight: "600", color: c.text }}>{t("Jelli · 水母", "Jelli")}</Text>
        <Note text={t(`版本 ${manifest.version}`, `Version ${manifest.version}`)} /><Note text={t("与本机 Agent 聊天，管理它们的任务和记忆。", "Chat with local agents and manage their tasks and memories.")} /></View></If>
      <If when={s.section() === "shortcuts"}><ShortcutList /></If>
    </View>
  </Dialog>;
}

type Shortcut = { action: () => string; keys: readonly string[]; alternate?: readonly string[] };
const shortcutGroups: { title: () => string; shortcuts: Shortcut[] }[] = [
  {
    title: () => t("常用操作", "Common actions"),
    shortcuts: [
      { action: () => t("新建 Agent", "New agent"), keys: keys.create },
      { action: () => t("打开或关闭工作区搜索", "Toggle workspace search"), keys: keys.search },
    ],
  },
  {
    title: () => t("键盘操作", "Keyboard controls"),
    shortcuts: [
      { action: () => t("发送消息", "Send message"), keys: keys.send },
      { action: () => t("换行", "Insert line break"), keys: keys.newline },
      { action: () => t("关闭当前浮层或面板", "Close current overlay or panel"), keys: keys.close },
      { action: () => t("切换搜索结果", "Navigate search results"), keys: keys.up, alternate: keys.down },
      { action: () => t("打开选中结果", "Open selected result"), keys: keys.send },
    ],
  },
];

function ShortcutList() {
  return <Scroll style={{ flex: 1 }} contentStyle={{ paddingTop: 3, gap: 20 }}>
    <Each of={shortcutGroups}>{group => <View>
      <Text style={{ fontSize: 13, fontWeight: "500", color: c.muted, marginBottom: 6 }}>{group().title()}</Text>
      <Each of={group().shortcuts}>{item => <View style={{ ...row, minHeight: 44 }}>
        <Text style={{ flex: 1, fontSize: 14, color: c.text }}>{item().action()}</Text>
        <Keycaps keys={item().keys} />
        <If when={item().alternate}>
          <Text style={{ fontSize: 12, color: c.muted }}>{t("或", "or")}</Text>
          <Keycaps keys={item().alternate!} />
        </If>
      </View>}</Each>
    </View>}</Each>
  </Scroll>;
}
