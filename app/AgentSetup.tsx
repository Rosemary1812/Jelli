import { t, localizeError } from "./i18n";
import { Canvas, Path2D, cleanup, computed, openUrl, signal, Scroll, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import type { Jelli } from "jelli/native";
import { Avatar } from "./Avatar";
import type { Mascot } from "./sea-mascots";
import { c, dark, row } from "./palette";
import { kernelLabels } from "./engine-labels";
import { Note, SettingField } from "./SettingsControls";
import { AgentMark } from "./AgentMark";

type Settings = Awaited<ReturnType<typeof Jelli.snapshot>>["settings"];
type Verified = { settings: Settings; proof: string };
type Page = "choose" | "custom" | "checking" | "results" | "name";
const muted = () => dark() ? "#b5b6bd" : "#65656f";
const green = () => dark() ? "#afd6be" : "#507360";

function message(e: unknown) {
  return e instanceof SyntaxError ? t("启动参数须为 JSON 字符串数组，例如 [\"--acp\"]。", "Enter arguments as a JSON array of strings, e.g. [\"--acp\"].") : e instanceof Error ? e.message : String(e);
}

function Control(p: { id?: string; label: string; press: () => void; primary?: boolean; disabled?: boolean }) {
  return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={p.press}
    hoverStyle={{ backgroundColor: p.primary ? c.accentHover : c.bubble }} focusVisibleStyle={{ borderColor: c.accent, borderWidth: 2 }}
    style={{ alignItems: "center", justifyContent: "center", height: p.primary ? 46 : 32, paddingHorizontal: 6, borderRadius: p.primary ? 23 : 10, backgroundColor: p.primary ? c.accent : "transparent", opacity: p.disabled ? 0.45 : 1 }}>
    <Text style={{ fontSize: p.primary ? 16 : 14, fontWeight: p.primary ? "500" : "400", color: p.primary ? c.onAccent : muted() }}>{p.label}</Text>
  </Button>;
}

function Tile(p: { id: string; engine: string; title: string; selected: boolean; width: number; toggle: () => void }) {
  return <Button testID={p.id} accessibilityLabel={p.title + (p.selected ? t("，已选", ", selected") : t("，未选", ", not selected"))} onPress={p.toggle}
    focusVisibleStyle={{ borderColor: c.accent, borderWidth: 2 }} hoverStyle={{ backgroundColor: c.bubble }}
    style={{ ...row, gap: 11, width: p.width, height: 60, borderRadius: 16, paddingHorizontal: 15, borderWidth: 1,
      borderColor: p.selected ? "transparent" : c.line, backgroundColor: p.selected ? (dark() ? "#303b35" : "#f2f4f1") : c.card }}>
    <AgentMark engine={p.engine} />
    <Text style={{ flex: 1, numberOfLines: 1, fontSize: 15, fontWeight: p.selected ? "500" : "400", color: p.selected ? c.text : muted() }}>{p.title}</Text>
    <Canvas style={{ width: 18, height: 18 }} draw={ctx => {
      ctx.strokeStyle = p.selected ? green() : muted();
      ctx.lineWidth = 1.6; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.stroke(new Path2D(p.selected ? "M2 9l5 5L16 4" : "M3 9h12M9 3v12"));
    }} />
  </Button>;
}

export function AgentSetup(p: { client: typeof Jelli; agentId: string; initial: Settings; migration: boolean; photo?: string; mascot: Mascot; tint: string; refresh: () => Promise<void>; history: () => void; width: number; height: number }) {
  const id = p.agentId, initial = p.initial;
  const page = signal<Page>("choose"), error = signal(""), saving = signal(false);
  const found = signal<string[]>([]), selected = signal<string[]>([]), scanning = signal(false);
  const more = signal(false), advanced = signal(false), name = signal(initial.name);
  const codexPath = signal(initial.codexPath), piPath = signal(initial.piPath);
  const custom = signal<Settings | null>(null), customName = signal(""), command = signal(""), args = signal(""), json = signal(false);
  const verified = signal<Record<string, Verified>>({}), failed = signal<Record<string, string>>({});
  const primary = signal(""), completed = signal(0), total = signal(0);
  const wide = () => p.width >= 900;
  const cardWidth = () => Math.min(530, p.width - 32);
  const padding = () => cardWidth() >= 500 ? 29 : 16;
  const inner = () => cardWidth() - 2 * padding() - 2;
  const columns = () => inner() >= 400 ? 2 : 1;
  const tileWidth = () => Math.floor((inner() - 10 * (columns() - 1)) / columns());
  const label = (k: string) => k === "custom" ? custom()?.acpName ?? t("自定义 ACP", "Custom ACP") : kernelLabels[k] ?? k;
  const available = computed(() => custom() ? [...found(), "custom"] : found());
  const visible = computed(() => more() || !found().length ? available() :
    [...available(), ...selected().filter(k => !available().includes(k))]);
  const others = computed(() => Object.keys(kernelLabels).filter(k => k !== "custom" && !found().includes(k)));
  const all = () => available().length > 0 && available().every(k => selected().includes(k));
  const successes = () => selected().filter(k => verified()[k]);
  const failures = () => selected().filter(k => failed()[k]);
  const first = () => primary() || successes()[0] || "";
  const button = () => selected().length === 0 ? t("连接所选 Agent", "Connect selected agents") : selected().length === 1 ? t("连接 ", "Connect ") + label(selected()[0]) : t("连接 " + selected().length + " 个 Agent", "Connect " + selected().length + " agents");
  const excluded = new Set<string>();
  let generation = 0, active = true;
  cleanup(() => { active = false; generation++; });

  async function discover() {
    if (scanning()) return;
    scanning.set(true); error.set("");
    try {
      const ids = await p.client.discoverAgents(id);
      if (!active) return;
      const manual = selected().filter(k => !found().includes(k) && !ids.includes(k));
      found.set(ids);
      selected.set([...ids.filter(k => !excluded.has(k)), ...manual]);
    } catch (e) { if (active) error.set(message(e)); }
    finally { if (active) scanning.set(false); }
  }
  void discover();
  function toggle(k: string) {
    if (selected().includes(k)) {
      excluded.add(k);
      selected.set(selected().filter(i => i !== k));
    } else {
      excluded.delete(k);
      selected.set([...selected(), k]);
    }
  }
  function toggleAll() {
    for (const k of all() ? [...selected()] : available().filter(k => !selected().includes(k))) toggle(k);
  }
  function back() {
    generation++;
    page.set("choose"); error.set("");
  }
  function editCustom() {
    customName.set(custom()?.acpName ?? initial.acpName);
    command.set(custom()?.acpCommand ?? initial.acpCommand);
    const values = custom()?.acpArgs ?? initial.acpArgs;
    json.set(values.some(v => !v || v.includes("\n")));
    args.set(json() ? JSON.stringify(values) : values.join("\n"));
    error.set(""); page.set("custom");
  }
  function parseArgs(): string[] {
    const values: unknown = json() ? JSON.parse(args() || "[]") : args().split(/\r?\n/).filter(Boolean);
    if (!Array.isArray(values) || !values.every(v => typeof v === "string")) throw new Error(t("请填写字符串数组", "Enter an array of strings"));
    return values;
  }
  function changeArgsMode() {
    try {
      const values = parseArgs();
      if (json() && values.some(v => !v || v.includes("\n"))) throw new Error(t("含空参数或换行时请保留 JSON 格式", "Use JSON for empty arguments or line breaks"));
      args.set(json() ? values.join("\n") : JSON.stringify(values));
      json.set(!json()); error.set("");
    } catch (e) { error.set(message(e)); }
  }
  async function browse() {
    try { const path = await p.client.chooseExecutable(); if (path && active) command.set(path); }
    catch (e) { error.set(message(e)); }
  }
  function addCustom() {
    try {
      if (!customName().trim() || !command().trim()) throw new Error(t("请填写 ACP 名称和可执行文件", "Enter an ACP name and executable"));
      custom.set({ ...initial, kernel: "custom", acpName: customName().trim(), acpCommand: command().trim(), acpArgs: parseArgs(), acpModel: "" });
      if (!selected().includes("custom")) toggle("custom");
      back();
    } catch (e) { error.set(message(e)); }
  }
  async function check(keys: string[], retry = false) {
    if (!keys.length || page() === "checking") return;
    const run = ++generation;
    if (!retry) { verified.set({}); failed.set({}); primary.set(""); }
    else if (!primary()) primary.set(first());
    completed.set(0); total.set(keys.length); error.set(""); page.set("checking");
    let index = 0;
    async function worker() {
      while (run === generation && index < keys.length) {
        const k = keys[index++];
        const settings: Settings = { ...(k === "custom" ? custom()! : initial), kernel: k, acpModel: "", codexPath: codexPath().trim(), piPath: piPath().trim() };
        try {
          const proof = await p.client.connectAgent(id, settings);
          if (run !== generation) return;
          verified.set({ ...verified(), [k]: { proof, settings } });
          failed.set({ ...failed(), [k]: "" });
        } catch (e) {
          if (run !== generation) return;
          failed.set({ ...failed(), [k]: message(e) });
        }
        completed.set(completed() + 1);
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    if (run !== generation) return;
    if (successes().length === 1 && !failures().length) await proceed();
    else page.set("results");
  }
  async function proceed() {
    if (p.migration) { page.set("results"); await finish(); }
    else page.set("name");
  }
  async function finish() {
    const chosen = verified()[first()];
    if (!chosen || saving()) return;
    saving.set(true); error.set("");
    try {
      const profile = verified().custom?.settings;
      if (profile) await p.client.saveLocalEngine("", profile.acpName, profile.acpCommand, profile.acpArgs, "");
      await p.client.completeSetup(id, { ...chosen.settings, name: p.migration ? initial.name : name().trim() }, chosen.proof);
      if (active) await p.refresh();
    } catch (e) { if (active) error.set(message(e)); }
    finally { if (active) saving.set(false); }
  }
  function grid(items: () => string[]) {
    return <View style={{ ...row, gap: 10, flexWrap: "wrap" }}><Each of={items()}>{key =>
      <Tile id={"choose-" + key()} engine={key()} title={label(key())} width={tileWidth()} selected={selected().includes(key())} toggle={() => toggle(key())} />
    }</Each></View>;
  }
  const expanded = () => more() || !found().length;
  const gridHeight = () => Math.min(270, Math.ceil(visible().length / columns()) * 70 - 10);
  const title = () => page() === "name" ? t("给助手起个名字", "Name your assistant") : p.migration ? t("为" + initial.name + "更换本地 Agent", "Change local agent for " + initial.name) : t("连接本地 Agent", "Connect local agents");
  const hint = () => {
    if (page() === "name") return label(first()) + t(" 已连接。以后可在助手设置中切换引擎。", " is connected. You can switch engines in assistant settings.");
    if (p.migration) return t("更换后会保留原来的聊天、记忆和事项。", "Your chats, memories and tasks will be kept.");
    if (page() === "results") return t("为首位助手选一个 Agent。以后可以在助手设置中切换。", "Choose an agent for your first assistant. You can change it later in settings.");
    if (page() === "custom") return t("添加支持 ACP 协议的本地程序。连接后可在「本机引擎」中管理。", "Add a local program that supports ACP. Manage it under Local engines once connected.");
    if (page() === "checking") return t("正在验证所选 Agent 的连接。", "Checking your selected agents.");
    if (!found().length) return t("选择已安装并登录的 Agent，水母会验证连接。", "Select agents you have installed and signed in to. Jelli will check the connections.");
    return t("默认全选本机找到的 Agent。\n点一下不想连接的 Agent 即可取消。", "All detected agents are selected by default.\nClick an agent to deselect it.");
  };
  return <Scroll testID="agent-setup" style={{ flex: 1, backgroundColor: c.paper }}
    contentStyle={{ minHeight: p.height, justifyContent: "center", alignItems: "center", paddingVertical: 32 }}>
    <View style={{ flexDirection: wide() ? "row" : "column", alignItems: "center", gap: wide() ? 40 : 22 }}>
      <View style={{ width: wide() ? 296 : cardWidth(), gap: wide() ? 20 : 10, alignItems: "flex-start" }}>
        <Avatar size={wide() ? 105 : 56} photo={p.photo} mascot={p.mascot} tint={p.tint} state="idle" static />
        <Text style={{ fontSize: wide() ? 33 : 25, fontWeight: "600", color: c.text }}>{title()}</Text>
        <Text style={{ fontSize: wide() ? 16 : 14, lineHeight: wide() ? 29 : 21, color: muted() }}>{hint()}</Text>
      </View>
      <View style={{ width: cardWidth(), gap: 16, padding: padding(), borderRadius: 27, borderColor: c.line, borderWidth: 1, backgroundColor: c.card }}>
        <If when={page() === "choose"}>
          <View style={{ gap: 5 }}>
            <View style={{ ...row, justifyContent: "space-between" }}>
              <Text style={{ flex: 1, fontSize: 17, fontWeight: "500", color: c.text }}>{scanning() ? t("正在检测…", "Scanning…") : error() && !found().length ? t("检测未完成", "Scan incomplete") : found().length ? t("在本机找到 " + found().length + " 个 Agent", "Local agents found: " + found().length) : t("未找到本地 Agent", "No local agents found")}</Text>
              <Control label={t("↻  重新检测", "↻  Scan again")} id="rescan" disabled={scanning()} press={() => { void discover(); }} />
            </View>
            <If when={available().length > 0}><View style={{ ...row, justifyContent: "space-between" }}>
              <Text style={{ fontSize: 14, color: muted() }}>{t("已选 " + selected().length + " 个", selected().length + " selected")}</Text>
              <Control id="toggle-all" label={all() ? t("取消全选", "Deselect all") : t("全选", "Select all")} press={toggleAll} />
            </View></If>
          </View>
          <If when={available().length > 0}><Scroll testID="detected-grid" style={{ height: gridHeight(), marginRight: -padding() }} contentStyle={{ paddingRight: padding() }}>{grid(visible)}</Scroll></If>
          <If when={!found().length && !scanning()}>
            <Note text={t("可以先安装 Codex，在终端运行 codex login 登录，然后重新检测。", "Install Codex, run codex login in Terminal, then scan again.")} />
            <Control label={t("查看 Codex 安装说明 ↗", "Codex installation guide ↗")} press={() => { void openUrl("https://developers.openai.com/codex/cli/").catch(e => error.set(message(e))); }} />
          </If>
          <View style={{ ...row, flexWrap: "wrap", justifyContent: "space-between" }}>
            <If when={found().length && others().length}><Control id="other-agents" label={(more() ? t("⌃  收起", "⌃  Show less") : t("⌄  其他 Agent", "⌄  Other agents")) + t("（", " (") + others().length + t("）", ")")} press={() => more.set(!more())} /></If>
            <Control id="choose-custom" label={custom() ? t("编辑自定义 ACP  ›", "Edit custom ACP  ›") : t("‹/›  自定义 ACP  ›", "‹/›  Custom ACP  ›")} press={editCustom} />
          </View>
          <If when={expanded() && others().length && !scanning()}>
            <Note text={t("未自动检测到 · 可手动选择已安装的程序", "Not detected · Select installed programs manually")} />
            <Scroll style={{ height: Math.min(200, Math.ceil(others().length / columns()) * 70 - 10), marginRight: -padding() }} contentStyle={{ paddingRight: padding() }}>{grid(others)}</Scroll>
          </If>
          <If when={selected().includes("codex") || selected().includes("pi")}>
            <If when={expanded() || !others().length || advanced()}>
              <Control label={advanced() ? t("收起程序路径", "Hide paths") : t("更改程序路径", "Edit paths")} press={() => advanced.set(!advanced())} />
            </If>
            <If when={advanced()}>
              <If when={selected().includes("codex")}><SettingField label={t("Codex 程序路径", "Codex path")} value={codexPath()} change={codexPath.set} /></If>
              <If when={selected().includes("pi")}><SettingField label={t("Pi 程序路径", "Pi path")} value={piPath()} change={piPath.set} /></If>
            </If>
          </If>
          <View style={{ borderTopWidth: 1, borderColor: c.line, paddingTop: 20 }}>
            <Control id="connect-agent" primary label={button()} disabled={!selected().length || scanning()} press={() => { void check(selected()); }} />
          </View>
        </If>
        <If when={page() === "custom"}>
          <View style={{ alignItems: "flex-start" }}><Control label={t("‹  返回选择", "‹  Back")} press={back} /></View>
          <Text style={{ fontSize: 22, fontWeight: "600", color: c.text }}>{t("自定义 ACP", "Custom ACP")}</Text>
          <SettingField label={t("ACP 名称", "ACP name")} value={customName()} change={customName.set} placeholder="My Agent" />
          <View style={{ ...row, alignItems: "flex-end" }}>
            <View style={{ flex: 1 }}><SettingField label={t("可执行文件", "Executable")} value={command()} change={command.set} placeholder={t("程序名或绝对路径", "Program name or absolute path")} /></View>
            <Control label={t("浏览…", "Browse…")} press={() => { void browse(); }} />
          </View>
          <View style={{ gap: 4 }}>
            <View style={{ ...row, justifyContent: "space-between" }}>
              <Text style={{ fontSize: 13, color: muted() }}>{t("启动参数（可选）", "Arguments (optional)")}</Text>
              <Control label={json() ? t("按行填写", "One per line") : t("切换为 JSON", "Use JSON")} press={changeArgsMode} />
            </View>
            <Input multiline accessibilityLabel={t("启动参数", "Arguments")} value={args()} onChange={e => args.set(e.value)} placeholder={json() ? '["--acp"]' : "--acp"}
              style={{ height: 65, padding: 10, borderRadius: 10, fontSize: 14, color: c.text, backgroundColor: c.bubble }} />
          </View>
          <Note text={json() ? t("填写 JSON 字符串数组。", "Enter a JSON array of strings.") : t("每行一个参数，添加后会自动选中。", "One argument per line. The new agent will be selected automatically.")} />
          <Control primary id="add-custom" label={t("添加并返回", "Add and return")} press={addCustom} />
        </If>
        <If when={page() === "checking"}>
          <Text style={{ fontSize: 18, color: c.text }}>{t("正在连接 ", "Connecting ") + completed() + " / " + total()}</Text>
          <Note text={t("返回后将不再开始新的检查，已启动的检查会自行结束。", "Going back stops new checks. Checks in progress will finish.")} />
          <Control label={t("返回选择", "Back")} press={back} />
        </If>
        <If when={page() === "results"}>
          <Text style={{ fontSize: 20, fontWeight: "600", color: c.text }}>{t("已连接 " + successes().length + " 个 Agent", "Connected agents: " + successes().length)}</Text>
          <Each of={successes()}>{k =>
            <Button testID={"use-" + k()} accessibilityLabel={t("使用 ", "Use ") + label(k())} disabled={saving()} onPress={() => primary.set(k())}
              focusVisibleStyle={{ borderWidth: 2, borderColor: c.accent }} style={{ ...row, height: 54, paddingHorizontal: 15, borderRadius: 15, backgroundColor: first() === k() ? (dark() ? "#303b35" : "#f2f4f1") : c.card }}>
              <AgentMark engine={k()} /><Text style={{ flex: 1, fontSize: 15, color: c.text }}>{label(k())}</Text>
              <Text style={{ fontSize: 17, color: green() }}>{first() === k() ? "◉" : "○"}</Text>
            </Button>
          }</Each>
          <If when={failures().length}><Text style={{ fontSize: 14, color: muted() }}>{t("尚未连接", "Not connected")}</Text></If>
          <Each of={failures()}>{k =>
            <View style={row}><AgentMark engine={k()} /><View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: c.text, fontSize: 15 }}>{label(k())}</Text>
              <Note error text={localizeError(failed()[k()])} />
            </View><Control id={"retry-" + k()} label={t("重试", "Retry")} disabled={saving()} press={() => { void check([k()], true); }} /></View>
          }</Each>
          <Control label={t("返回选择", "Back")} disabled={saving()} press={back} />
          <If when={successes().length}><Control primary id="continue-setup" label={t("使用 " + label(first()) + " 继续", "Continue with " + label(first()))} disabled={saving()} press={() => { void proceed(); }} /></If>
        </If>
        <If when={page() === "name"}>
          <Text style={{ fontSize: 13, color: muted() }}>{t("助手名字", "Assistant name")}</Text>
          <Input autoFocus accessibilityLabel={t("助手名字", "Assistant name")} value={name()} onChange={e => name.set(e.value)} style={{ height: 40, paddingHorizontal: 12, fontSize: 15, color: c.text, backgroundColor: c.bubble, borderRadius: 12 }} />
          <Control id="finish-setup" label={saving() ? t("正在保存…", "Saving…") : t("开始对话", "Start chatting")} primary disabled={saving() || !name().trim()} press={() => { void finish(); }} />
          <Control label={t("重新选择 Agent", "Choose another agent")} disabled={saving()} press={() => { if (selected().length > 1) page.set("results"); else back(); }} />
        </If>
        <If when={error()}><Note error text={localizeError(error())} /></If>
        <If when={p.migration}><Control label={t("返回聊天历史", "Back to chat history")} disabled={saving()} press={p.history} /></If>
      </View>
    </View>
  </Scroll>;
}
