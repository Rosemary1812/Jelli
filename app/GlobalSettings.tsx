import type { TracePress } from "./interaction";
import { permissionChoices } from "./permissions";
import { language, localizeError, t, type Language } from "./i18n";
import type { Jelli } from "jelli/native";
import { DeveloperSettings, type createDeveloperTools } from "./DeveloperTools";
import { Canvas, createAnimatedValue, Easing, effect, Path2D, reduceMotion, Scroll, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import { About } from "./About";
import { c, dark, row } from "./palette";
import { Note, SettingButton, SettingChoice, SettingSwitch, settingsTransition } from "./SettingsControls";
import { Keycaps, keys } from "./Shortcuts";
import { LocalEngines } from "./LocalEngines";
import { TelegramSettings } from "./TelegramSettings";

const sections = [
  {
    id: "general", label: () => t("通用", "General"),
    icon: new Path2D("M2 5H5M9 5H18M5 3H9V7H5Z M2 14H11M15 14H18M11 12H15V16H11Z"),
  },
  {
    id: "engines", label: () => t("本机引擎", "Local engines"),
    icon: new Path2D("M2 3H18V14H2Z M10 14V17M7 17H13"),
  },
  {
    id: "telegram", label: () => "Telegram",
    icon: new Path2D("M2 9L18 2L14 18L9 13L6 16V11Z M6 11L14 6L9 13"),
  },
  {
    id: "shortcuts", label: () => t("快捷键", "Shortcuts"),
    icon: new Path2D("M1 4H19V16H1Z M4 8h.4M8 8h.4M12 8h.4M16 8h.4M6 12H14"),
  },
  {
    id: "experiments", label: () => t("实验性功能", "Experiments"),
    icon: new Path2D("M7 2H13 M8 2V8L3 16Q2 18 5 18H15Q18 18 17 16L12 8V2 M6 12H14"),
  },
  {
    id: "about", label: () => t("关于", "About"),
    icon: new Path2D("M18 10a8 8 0 1 1-16 0a8 8 0 1 1 16 0 M10 9V14M10 6V6.2"),
  },
] as const;
type Section = typeof sections[number]["id"];
type Appearance = "system" | "light" | "dark";
const appearances = [{ value: "system", label: () => t("跟随系统", "System") }, { value: "light", label: () => t("浅色", "Light") }, { value: "dark", label: () => t("深色", "Dark") }] as const;
const sendModes = [{ value: "steer", label: () => t("立即引导", "Steer") }, { value: "queue", label: () => t("排队发送", "Queue") }] as const;
type SendMode = typeof sendModes[number]["value"];
const sizes = [{ value: 14, label: () => t("小", "Small") }, { value: 16, label: () => t("标准", "Default") }, { value: 19, label: () => t("大", "Large") }] as const;

export function createGlobalSettings(simulated = false, storage: Pick<typeof Storage, "getItem" | "setItem"> = Storage) {
  const section = signal<Section | null>(null), error = signal("");
  const appearance = signal<Appearance>("system"), fontSize = signal<number>(16);
  const changingAppearance = signal(false), changingSize = signal(false);
  const sendMode = signal<SendMode>("steer"), changingMode = signal(false);
  const changingLanguage = signal(false);
  const knownLanguage = signal(simulated), knownMode = signal(false), knownAppearance = signal(false), knownSize = signal(false);
  type Failure = { key: string; message: string; action?: () => void | Promise<void> };
  let failures: Failure[] = [];
  function showNext() { error.set(failures[0]?.message ?? ""); }
  function fail(message: string, action?: () => void | Promise<void>, key = message) {
    const index = failures.findIndex(item => item.key === key);
    const failure = { key, message, action };
    if (index < 0) failures.push(failure); else failures[index] = failure;
    showNext();
  }
  function resolve(key: string) { failures = failures.filter(item => item.key !== key); showNext(); }
  function clearError() { if (failures[0]?.message === error()) failures.shift(); showNext(); }
  const retrying = signal(false);
  async function retry() {
    const current = failures[0];
    if (retrying() || !current?.action || current.message !== error()) return;
    retrying.set(true);
    try { await current.action(); } finally { retrying.set(false); }
  }
  const canRetry = () => Boolean(!retrying() && failures[0]?.action && failures[0]?.message === error());
  const revision = { language: 0, mode: 0, appearance: 0, size: 0 };
  const reads = { language: 0, mode: 0, appearance: 0, size: 0 };
  async function readLanguage() {
    if (simulated) return;
    const version = revision.language, request = ++reads.language;
    try { const value = await storage.getItem("uiLanguage"); if (version !== revision.language || request !== reads.language) return; if (value === "en" || value === "zh-CN" || value === "system") language.set(value); knownLanguage.set(true); resolve("language"); }
    catch { if (version === revision.language && request === reads.language) { knownLanguage.set(false); fail(t("无法读取界面语言", "Could not load language"), readLanguage, "language"); } }
  }
  async function readMode() {
    const version = revision.mode, request = ++reads.mode;
    try { const value = await storage.getItem("chatSendMode"); if (version !== revision.mode || request !== reads.mode) return; sendMode.set(value === "queue" ? "queue" : "steer"); knownMode.set(true); resolve("mode"); }
    catch { if (version === revision.mode && request === reads.mode) { knownMode.set(false); fail(t("无法读取发送方式", "Could not load send mode"), readMode, "mode"); } }
  }
  async function readAppearance() {
    const version = revision.appearance, request = ++reads.appearance;
    try { const value = await storage.getItem("appearance"); if (version !== revision.appearance || request !== reads.appearance) return; const next = value === "light" || value === "dark" ? value : "system"; appearance.set(next); if (!simulated) setColorScheme(next); knownAppearance.set(true); resolve("appearance"); }
    catch { if (version === revision.appearance && request === reads.appearance) { knownAppearance.set(false); fail(t("无法读取外观设置", "Could not load appearance"), readAppearance, "appearance"); } }
  }
  async function readSize() {
    const version = revision.size, request = ++reads.size;
    try { const value = await storage.getItem("chatFontSize"); if (version !== revision.size || request !== reads.size) return; const saved = sizes.find(size => String(size.value) === value); if (saved) fontSize.set(saved.value); knownSize.set(true); resolve("size"); }
    catch { if (version === revision.size && request === reads.size) { knownSize.set(false); fail(t("无法读取聊天字号", "Could not load text size"), readSize, "size"); } }
  }
  let returnTo: (() => void) | undefined;
  const languageReady = readLanguage();
  const modeReady = readMode();
  void readAppearance();
  void readSize();
  return {
    section, error, appearance, fontSize, changingAppearance, changingSize,
    sendMode, changingMode, modeReady,
    changingLanguage, knownLanguage, knownMode, knownAppearance, knownSize, canRetry, retry, clearError, fail, resolve,
    async chooseLanguage(value: Language) {
      if (changingLanguage()) return;
      if (simulated) { fail(t("请在主窗口切换界面语言。", "Change language in the main window.")); return; }
      changingLanguage.set(true);
      await languageReady;
      revision.language++;
      try {
        await storage.setItem("uiLanguage", value);
         language.set(value); knownLanguage.set(true); resolve("language");
      } catch { fail(t("无法保存界面语言，请重试", "Could not save language. Try again."), () => this.chooseLanguage(value), "language"); }
      finally { changingLanguage.set(false); }
    },
    async chooseMode(value: SendMode) {
      if (changingMode()) return;
      changingMode.set(true);
      await modeReady;
      revision.mode++;
      try { if (!simulated) await storage.setItem("chatSendMode", value); sendMode.set(value); knownMode.set(true); resolve("mode"); }
      catch { fail(t("无法保存发送方式，请重试", "Could not save send mode. Try again."), () => this.chooseMode(value), "mode"); }
      finally { changingMode.set(false); }
    },
    open(target: Section = "general", onReturn?: () => void) { returnTo = onReturn; section.set(target); },
    close() { if (!section()) return; section.set(null); const back = returnTo; returnTo = undefined; back?.(); },
    async chooseAppearance(value: Appearance) {
      if (changingAppearance()) return;
      if (simulated) { fail(t("外观由主窗口控制，请在主窗口切换。", "Change appearance in the main window.")); return; }
      changingAppearance.set(true);
      revision.appearance++;
      try { await storage.setItem("appearance", value); appearance.set(value); setColorScheme(value); knownAppearance.set(true); resolve("appearance"); }
      catch { fail(t("无法保存外观设置，请重试", "Could not save appearance. Try again."), () => this.chooseAppearance(value), "appearance"); }
      finally { changingAppearance.set(false); }
    },
    async chooseSize(value: number) {
      if (changingSize()) return;
      changingSize.set(true);
      revision.size++;
      try { if (!simulated) await storage.setItem("chatFontSize", String(value)); fontSize.set(value); knownSize.set(true); resolve("size"); }
      catch { fail(t("无法保存聊天字号，请重试", "Could not save text size. Try again."), () => this.chooseSize(value), "size"); }
      finally { changingSize.set(false); }
    },
  };
}

export function GlobalSettings(p: {
  press: TracePress;
  defaultAgentPermission: string; setDefaultAgentPermission: (mode: string) => Promise<void>;
  channelEnabled: boolean; setChannelEnabled: (enabled: boolean) => Promise<void>;
  telegramEnabled: boolean; setTelegramEnabled: (enabled: boolean) => Promise<void>;
  client: typeof Jelli; developer: ReturnType<typeof createDeveloperTools>;
  settings: ReturnType<typeof createGlobalSettings>; viewport: { width: number; height: number };
}) {
  const s = p.settings;
  const contentOpacity = createAnimatedValue(1);
  function selectSection(next: Section) {
    if (s.section() === next) return;
    s.section.set(next);
    if (reduceMotion()) return contentOpacity.set(1);
    contentOpacity.set(0.7);
    contentOpacity.timing(1, { duration: 140, easing: Easing.out(Easing.cubic) });
  }
  const savingPermission = signal(false);
  async function choosePermission(mode: string) {
    if (savingPermission() || mode === p.defaultAgentPermission) return;
    savingPermission.set(true);
    try { await p.setDefaultAgentPermission(mode); s.resolve("permission"); }
    catch (error) { s.fail(String(error), () => choosePermission(mode), "permission"); }
    finally { savingPermission.set(false); }
  }
  effect(() => {
    if (s.section() === "telegram" && !p.telegramEnabled) s.section.set("experiments");
  });
  function Experiment(item: {
    id: "channel" | "telegram"; title: string; note: string; label: string;
    enabled: boolean; save: (enabled: boolean) => Promise<void>;
  }) {
    const saving = signal(false);
    async function toggle(enabled: boolean) {
      if (saving()) return;
      saving.set(true);
      try { await item.save(enabled); s.resolve(item.id); }
      catch (error) { s.fail(String(error), () => toggle(enabled), item.id); }
      finally { saving.set(false); }
    }
    return <View style={{ ...row, gap: 18, paddingVertical: 8 }}>
      <View style={{ flex: 1, gap: 6 }}>
        <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{item.title}</Text>
        <Note text={item.note} />
      </View>
      <SettingSwitch feedback id={`${item.id}-switch`} label={item.label} checked={item.enabled} disabled={saving()}
        change={enabled => p.press(item.id === "channel" ? "channel" : "settings", () => { void toggle(enabled); })} />
    </View>;
  }
  const width = () => Math.min(880, p.viewport.width - 24);
  const height = () => Math.min(640, p.viewport.height - 28);
  const compact = () => width() < 660;
  const group = () => ({ backgroundColor: c.card, borderRadius: 12, borderWidth: 1, borderColor: c.line });
  const heading = () => ({ fontSize: 14, fontWeight: "600" as const, color: c.text });
  function ErrorToast() {
    const progress = createAnimatedValue(reduceMotion() ? 1 : 0);
    if (!reduceMotion()) progress.timing(1, { duration: 130, easing: Easing.out(Easing.cubic) });
    return <View testID="settings-error-toast" style={{
      opacity: progress, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] }) }],
      position: "absolute", top: s.section() === "engines" ? 12 : 54, width: Math.min(320, width() - (compact() ? 40 : 248)),
      left: (width() - (compact() ? 0 : 208) - Math.min(320, width() - (compact() ? 40 : 248))) / 2,
      ...row, gap: 12, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12,
      backgroundColor: dark() ? "#373437" : "#ffffff", borderWidth: 1, borderColor: c.line,
      boxShadow: "0 4px 18px rgba(0,0,0,0.16)" }}>
      <Text style={{ flexShrink: 1, fontSize: 13, color: c.text }}>{localizeError(s.error())}</Text>
      <If when={s.canRetry()}><SettingButton id="settings-error-retry" label={t("重试", "Retry")} onPress={s.retry} /></If>
      <SettingButton id="settings-error-dismiss" label={t("关闭提示", "Dismiss")} text="×" onPress={s.clearError} />
    </View>;
  }
  return <Dialog testID="app-settings" accessibilityLabel={t("设置", "Settings")} onOpenChange={e => { if (!e.open) s.close(); }}
    backdropStyle={{ backgroundColor: "#00000030" }}
    style={{ position: "absolute", top: (p.viewport.height - height()) / 2, left: (p.viewport.width - width()) / 2,
      width: width(), height: height(), flexDirection: compact() ? "column" : "row", borderRadius: 16, overflow: "hidden", backgroundColor: c.paper }}>
    <View testID="settings-navigation" style={{ width: compact() ? "100%" : 208, backgroundColor: dark() ? c.sidebar : "#fafafa",
      borderRightWidth: compact() ? 0 : 1, borderBottomWidth: compact() ? 1 : 0, borderColor: c.line, padding: 8 }}>
      <If when={!compact()}><Text style={{ padding: 10, marginBottom: 14, fontSize: 14, fontWeight: "600", color: c.muted }}>{t("设置", "Settings")}</Text></If>
      <View style={{ flexDirection: compact() ? "row" : "column", flexWrap: compact() ? "wrap" : "nowrap", gap: 3 }}>
        <Each of={sections.filter(item => item.id !== "telegram" || p.telegramEnabled)} key={item => item.id}>{item => <Button accessibilityLabel={item().label()} testID={`settings-tab-${item().id}`}
          onPress={() => p.press("settings", () => selectSection(item().id))} hoverStyle={{ backgroundColor: s.section() === item().id ? c.lift : c.bubble }}
          activeStyle={{ backgroundColor: c.selected }}
          style={{ ...settingsTransition("background-color"), ...row, paddingHorizontal: compact() ? 8 : 11, paddingVertical: 7, borderRadius: 8,
            backgroundColor: s.section() === item().id ? c.lift : "transparent" }}>
          <If when={!compact()}><Canvas style={{ width: 20, height: 20 }} draw={ctx => {
            ctx.strokeStyle = s.section() === item().id ? c.text : c.muted;
            ctx.lineWidth = 1.5; ctx.lineCap = "round"; ctx.lineJoin = "round";
            ctx.stroke(item().icon);
          }} /></If>
          <Text style={{ fontSize: 14, fontWeight: s.section() === item().id ? "600" : "400", color: s.section() === item().id ? c.text : c.muted }}>{item().label()}</Text>
        </Button>}</Each>
      </View>
    </View>
    <View testID="settings-body" style={{ flex: 1 }}>
      <If when={s.section() !== "engines"}><View style={{ ...row, height: 50, paddingHorizontal: compact() ? 10 : 20, borderBottomWidth: 1, borderColor: c.line }}>
        <Text style={{ color: c.muted, fontSize: 15 }}>{t("设置", "Settings")}   /</Text>
        <Text style={{ flex: 1, fontSize: 16, fontWeight: "600", color: c.text }}>{sections.find(item => item.id === s.section())?.label()}</Text>
        <SettingButton feedback label={t("关闭应用设置", "Close settings")} text="×" closesPanel onPress={() => p.press("settings", s.close)} />
      </View></If>
      <View style={{ opacity: contentOpacity, flex: 1, gap: 10, paddingHorizontal: compact() ? 10 : 32, paddingVertical: 16 }}>
        <If when={s.section() === "engines"}><LocalEngines close={() => p.press("settings", s.close)} client={p.client} /></If>
        <If when={p.telegramEnabled && s.section() === "telegram"}><TelegramSettings client={p.client} /></If>
        <If when={s.section() === "general"}><Scroll style={{ flex: 1 }} contentStyle={{ gap: 10 }}>
          <Text style={heading()}>{t("界面", "Interface")}</Text>
          <View style={group()}>
            <SettingChoice first id="language" label={t("界面语言", "Language")} value={s.knownLanguage() ? language() : ""} disabled={s.changingLanguage()}
              items={[{ value: "system", title: t("跟随系统", "System") }, { value: "zh-CN", title: "简体中文" }, { value: "en", title: "English" }]}
              change={value => p.press("settings", () => { void s.chooseLanguage(value as Language); })} />
            <SettingChoice id="appearance" label={t("外观", "Appearance")} value={s.knownAppearance() ? s.appearance() : ""} disabled={s.changingAppearance()}
              items={appearances.map(item => ({ value: item.value, title: item.label() }))}
              change={value => p.press("settings", () => { void s.chooseAppearance(value as Appearance); })} />
            <SettingChoice id="chat-font" label={t("聊天字号", "Chat text size")} value={s.knownSize() ? String(s.fontSize()) : ""} disabled={s.changingSize()}
              items={sizes.map(item => ({ value: String(item.value), title: item.label() }))}
              change={value => p.press("settings", () => { void s.chooseSize(Number(value)); })} />
            <Text testID="font-preview" style={{ opacity: s.knownSize() ? 1 : 0.5, paddingHorizontal: 16, paddingBottom: 14, fontSize: s.fontSize(), lineHeight: s.fontSize() + 6, color: c.muted }}>{t("今天，想一起处理什么？", "What would you like to work on today?")}</Text>
          </View>
          <Text style={{ ...heading(), marginTop: 12 }}>{t("聊天", "Chat")}</Text>
          <View style={group()}>
            <SettingChoice first id="chat-mode" label={t("Agent 工作时发送消息", "Messages sent while an agent is busy")} value={s.knownMode() ? s.sendMode() : ""} disabled={s.changingMode()}
              items={sendModes.map(item => ({ value: item.value, title: item.label() }))}
              change={value => p.press("settings", () => { void s.chooseMode(value as SendMode); })} />
            <SettingChoice id="default-permission" label={t("新建 Agent 的默认权限", "Default permissions for new agents")} value={p.defaultAgentPermission} disabled={savingPermission()}
              items={permissionChoices().map(choice => ({ value: choice.mode, title: choice.label }))}
              change={value => p.press("settings", () => { void choosePermission(value); })} />
            <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
              <Note text={p.defaultAgentPermission === "full"
                ? t("新 Agent 默认获得完全访问权限。代建时可单独指定权限，不影响已有 Agent。", "New agents get full access by default. A creating agent can request a different mode. Existing agents are unaffected.")
                : t("代建时可单独指定权限，未指定时使用此设置。不影响已有 Agent。", "Agents can request a different mode when creating another agent. Existing agents are unaffected.")} />
            </View>
          </View>
        </Scroll></If>
        <If when={s.section() === "experiments"}>
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10 }}>
            <Experiment id="channel" title={t("请示频道", "Requests")} enabled={p.channelEnabled} save={p.setChannelEnabled}
              label={p.channelEnabled ? t("关闭请示频道", "Disable requests") : t("开启请示频道", "Enable requests")}
              note={t("在侧栏集中查看和回复多个 Agent 的请示。关闭后保留频道记录。", "Review and reply to agent requests in the sidebar. Turning this off keeps the history.")} />
            <Experiment id="telegram" title="Telegram" enabled={p.telegramEnabled} save={p.setTelegramEnabled}
              label={p.telegramEnabled ? t("关闭 Telegram", "Disable Telegram") : t("开启 Telegram", "Enable Telegram")}
              note={t("开启后可在设置中连接 Telegram 机器人。关闭后停止收发消息和转发审批，保留连接配置。", "Enable to connect a bot in Telegram settings. Turning this off stops messages and approval forwarding but keeps your configuration.")} />
            <DeveloperSettings tools={p.developer} close={s.close} />
          </Scroll>
        </If>
        <If when={s.section() === "about"}><About width={width() - (compact() ? 20 : 272)} height={height()} /></If>
        <If when={s.section() === "shortcuts"}><ShortcutList /></If>
      </View>
      <If when={s.error()}><ErrorToast /></If>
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
