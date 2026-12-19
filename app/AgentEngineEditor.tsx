import { t, localizeError } from "./i18n";
import { c } from "./palette";
import { cleanup, colorScheme, effect, keymap, Scroll, signal, Text, View, type ViewStyle } from "nsh";
import { Button, Dialog, Select } from "nsh/base";
import type { Personal } from "personal/native";
import { kernelLabels } from "./engine-labels";
import { Avatar } from "./Avatar";
import type { Mascot } from "./sea-mascots";

type Settings = Awaited<ReturnType<typeof Personal.snapshot>>["settings"];
type Models = Awaited<ReturnType<typeof Personal.engineModels>>;
type Model = Models[number];
type Catalog = { kind: "loading" } | { kind: "ready"; models: Models } | { kind: "error"; message: string };

type LocalEngine = Awaited<ReturnType<typeof Personal.localEngines>>[number];
function engineName(kernel: string, custom: string) {
  return kernel === "custom" && custom.trim() ? custom.trim() : kernelLabels[kernel] ?? kernel;
}
export function modelId(s: Settings) {
  if (s.kernel === "pi") return s.model;
  if (s.kernel === "codex") return s.codexModel;
  return s.kernel === "claude" ? "" : s.acpModel;
}
export function engineSummary(s: Settings) {
  return `${engineName(s.kernel, s.acpName)} · ${modelId(s) || t("默认模型", "Default model")}`;
}

const dark = () => colorScheme() === "dark";
const color = {
  get card() { return dark() ? "#242428" : "#fffefa"; },
  get ink() { return dark() ? "#eeeeee" : "#232b32"; },
  get muted() { return dark() ? "#b0b0b5" : "#616c73"; },
  get line() { return dark() ? "#444449" : "#e4e5e3"; },
  get field() { return dark() ? "#303034" : "#f5f5f2"; },
  get selected() { return c.selected; },
  get link() { return c.accent; },
  get green() { return dark() ? "#a9d8bb" : "#527e69"; },
  get error() { return dark() ? "#f7b5a8" : "#9a4036"; },
};
const row: ViewStyle = { flexDirection: "row", alignItems: "center", gap: 10 };

function Command(p: { id: string; label: string; title?: string; disabled?: boolean; primary?: boolean; link?: boolean; press: () => void }) {
  return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={p.press}
    hoverStyle={{ backgroundColor: p.primary ? c.accentHover : color.selected }} focusVisibleStyle={{ borderWidth: 2, borderColor: color.link }}
    style={{ alignItems: "center", justifyContent: "center", minHeight: 34, paddingHorizontal: p.link ? 4 : 13,
      borderRadius: 8, backgroundColor: p.primary ? c.accent : p.link ? "transparent" : color.field, opacity: p.disabled ? 0.5 : 1 }}>
    <Text style={{ fontSize: 13, fontWeight: "500", color: p.primary ? c.onAccent : p.link ? color.link : color.ink }}>{p.title ?? p.label}</Text>
  </Button>;
}
export function Choice(p: { id: string; label: string; items: { value: string; title: string; disabled?: boolean }[]; value: string; change: (v: string) => void; disabled: boolean }) {
  const title = () => p.items.find(item => item.value === p.value)?.title ?? p.items[0]?.title;
  return <View style={{ gap: 6 }}><Text style={{ fontSize: 13, color: color.muted }}>{p.label}</Text>
    <Select testID={p.id} accessibilityLabel={p.label} items={p.items} value={p.value} disabled={p.disabled} searchable={p.items.length > 12} searchPlaceholder={t("搜索模型", "Search models")}
      onChange={e => { if (e.value !== null) p.change(e.value); }}
      popupStyle={{ padding: 4, backgroundColor: color.card, borderColor: color.line, borderWidth: 1, borderRadius: 9 }}
      itemStyle={{ paddingHorizontal: 10, paddingVertical: 7, color: color.ink, fontSize: 14 }}
      trigger={<View style={{ ...row, paddingHorizontal: 12, height: 38, borderWidth: 1, borderColor: color.line, borderRadius: 8, backgroundColor: color.field }}>
        <Text style={{ flex: 1, numberOfLines: 1, fontSize: 14, color: color.ink }}>{title()}</Text>
        <If when={p.items.length > 1}><Text style={{ color: color.muted }}>⌄</Text></If>
      </View>} />
  </View>;
}

export function AgentEngineEditor(p: { client: typeof Personal; agentId: string; value: Settings; mascot: Mascot; tint: string; viewport: { width: number; height: number }; manage: (resume: () => void) => void; close: () => void }) {
  const id = p.agentId, original = p.value;
  const draft = signal<Settings>({ ...original });
  const managing = signal(false);
  const engines = signal<LocalEngine[]>([]);
  const scanError = signal("");
  const catalog = signal<Catalog>({ kind: "loading" }), saving = signal(false), error = signal("");
  let active = true, generation = 0;
  cleanup(() => { active = false; });
  const width = () => Math.min(712, p.viewport.width - 32);
  const height = () => Math.min(402, p.viewport.height - 32);
  const leftWidth = () => Math.max(110, Math.min(250, (width() - 50) * 0.38));
  const name = (kernel: string) => engineName(kernel, draft().acpName);
  const models = (): Models => { const c = catalog(); return c.kind === "ready" ? c.models : []; };
  const modelKey = (m: Model) => JSON.stringify([m.provider, m.id]);
  const currentModel = () => models().find(m => m.id === modelId(draft()) && (draft().kernel !== "pi" || m.provider === draft().provider));
  const modelUnavailable = () => catalog().kind === "ready" && Boolean(modelId(draft())) && !currentModel();
  const currentKey = () => { const m = currentModel(); return m ? modelKey(m) : modelId(draft()) || "default"; };
  const modelChoices = () => {
    const choices: { value: string; title: string; disabled?: boolean }[] = [{ value: "default", title: t("使用引擎默认模型", "Engine default") }, ...models().map(m => ({ value: modelKey(m), title: draft().kernel === "pi" ? `${m.provider} / ${m.label}` : m.label }))];
    if (modelId(draft()) && !currentModel()) choices.push({ value: currentKey(), title: modelUnavailable() ? t(`${modelId(draft())}（不可用）`, `${modelId(draft())} (unavailable)`) : modelId(draft()), disabled: true });
    return choices;
  };
  function matches(engine: LocalEngine, settings: Settings) {
    return engine.kernel === settings.kernel && (engine.kernel !== "custom" ||
      (engine.command === settings.acpCommand && engine.name === settings.acpName && JSON.stringify(engine.args) === JSON.stringify(settings.acpArgs)));
  }
  function choices() {
    const list = engines().filter(engine => engine.detected || engine.kernel === "custom" || matches(engine, original));
    if (!list.some(engine => matches(engine, original))) {
      list.unshift({ id: original.kernel, kernel: original.kernel, name: engineName(original.kernel, original.acpName),
        command: original.acpCommand, args: original.acpArgs, model: modelId(original), path: "", detected: false });
    }
    return list;
  }
  const effortChoices = () => [{ value: "default", title: t("使用引擎默认强度", "Engine default") }, ...(currentModel()?.efforts ?? []).map(v => ({ value: v, title: v }))];
  function patch(values: Partial<Settings>) { draft.set({ ...draft(), ...values }); error.set(""); }
  async function discover() {
    scanError.set("");
    try { const available = await p.client.localEngines(); if (active) engines.set(available); }
    catch (e) { if (active) scanError.set(String(e)); }
  }
  async function probe() {
    const attempt = ++generation;
    catalog.set({ kind: "loading" });
    try {
      const available = await p.client.engineModels(id, draft());
      if (active && generation === attempt) {
        catalog.set({ kind: "ready", models: available });
        if (draft().thinkingEffort && !currentModel()?.efforts.includes(draft().thinkingEffort)) patch({ thinkingEffort: "" });
      }
    } catch (e) { if (active && generation === attempt) catalog.set({ kind: "error", message: String(e) }); }
  }
  function chooseEngine(engine: LocalEngine) {
    if (saving()) return;
    if (!matches(engine, draft())) {
      const previous = matches(engine, original);
      patch({ kernel: engine.kernel, acpModel: previous ? original.acpModel : engine.model,
        thinkingEffort: previous ? original.thinkingEffort : "",
        ...(engine.kernel === "custom" ? { acpName: engine.name, acpCommand: engine.command, acpArgs: engine.args } : {}) });
    }
    void probe();
  }
  function chooseModel(key: string) {
    const m = models().find(option => modelKey(option) === key);
    if (!m && key !== "default") return;
    const value = m?.id ?? "";
    const kernel = draft().kernel;
    if (kernel === "pi") patch({ model: value, provider: m?.provider ?? "", thinkingEffort: "" });
    else if (kernel === "codex") patch({ codexModel: value, thinkingEffort: "" });
    else patch({ acpModel: value, thinkingEffort: "" });
    if (kernel === "pi") void probe();
  }
  function manage() {
    managing.set(true);
    p.manage(() => {
      if (!active) return;
      managing.set(false);
      void discover();
      void probe();
    });
  }
  async function apply() {
    if (saving() || modelUnavailable()) return;
    saving.set(true); error.set("");
    try {
      await p.client.switchEngine(id, draft());
      if (active) p.close();
    } catch (e) { if (active) error.set(String(e)); }
    finally { if (active) saving.set(false); }
  }
  function dismiss() { if (!saving()) p.close(); }
  effect(() => {
    if (managing()) return;
    return keymap.bind("escape", dismiss, { when: "always" });
  });
  void discover();
  void probe();

  function engineRow(engine: () => LocalEngine) {
    const selected = () => matches(engine(), draft());
    const detail = () => matches(engine(), original) ? t("当前", "Current") : selected() ? t("已选", "Selected") : "";
    return <Button testID={`engine-choice-${engine().id}`} accessibilityLabel={engine().name} selected={selected()}
      disabled={saving()} onPress={() => chooseEngine(engine())}
      hoverStyle={{ backgroundColor: color.field }} focusVisibleStyle={{ borderColor: color.link, borderWidth: 2 }}
      style={{ ...row, height: 38, paddingHorizontal: 12, borderRadius: 8, backgroundColor: selected() ? color.selected : color.card }}>
      <Text style={{ flex: 1, fontSize: 15, numberOfLines: 1, fontWeight: "500", color: selected() ? color.link : color.ink }}>{engine().name}</Text>
      <Text style={{ fontSize: 12, color: selected() ? color.link : color.muted }}>{detail()}</Text>
    </Button>;
  }
  function statusText() {
    const state = catalog();
    if (state.kind === "loading") return t("正在验证…", "Checking…");
    if (state.kind === "error") return t("连接失败", "Connection failed");
    if (modelUnavailable()) return t("模型不可用", "Model unavailable");
    // Pi can list a second profile even when its CLI default cannot connect.
    if (draft().kernel === "pi" && !draft().model && state.models.length) return t("已读取模型", "Models loaded");
    return t("连接可用", "Connected");
  }
  const problem = () => { const c = catalog(); return c.kind === "error" ? c.message : ""; };
  const pad = () => width() < 500 ? 14 : 22;
  return <If when={!managing()}><Dialog testID="engine-dialog" accessibilityLabel={t(`${original.name}的运行引擎`, `Engine for ${original.name}`)}
    closeOnEscape={false} closeOnBackdropPress={!saving()} onOpenChange={e => { if (!e.open) dismiss(); }}
    backdropStyle={{ backgroundColor: "#181b213c" }} style={{ position: "absolute", left: (p.viewport.width - width()) / 2,
      top: (p.viewport.height - height()) / 2, width: width(), height: height(), padding: pad(), borderWidth: 1,
      borderRadius: 20, borderColor: color.line, backgroundColor: color.card, gap: 15 }}>
    <View style={{ ...row, gap: 14, paddingBottom: 14, borderBottomWidth: 1, borderColor: color.line }}>
      <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: dark() ? color.field : "#f7ece6" }}>
        <Avatar name={original.name} size={38} mascot={p.mascot} tint={p.tint} state="idle" static />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}><Text style={{ fontSize: 21, fontWeight: "600", color: color.ink, numberOfLines: 1 }}>{t(`${original.name}的运行引擎`, `Engine for ${original.name}`)}</Text>
      </View>
      <Command id="engine-close" label={t("关闭引擎编辑器", "Close engine editor")} title="×" link disabled={saving()} press={dismiss} />
    </View>
    <View style={{ flex: 1, flexDirection: "row", gap: pad() }}>
      <View style={{ width: leftWidth(), paddingRight: 12, borderRightWidth: 1, borderColor: color.line, gap: 7 }}>
        <Text style={{ paddingLeft: 5, fontSize: 13, color: color.muted }}>{t("本机引擎", "Local engines")}</Text>
        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 4 }}><Each of={choices()} key={engine => engine.id}>{engineRow}</Each></Scroll>
        <View style={{ alignItems: "flex-start" }}><Command id="engine-manage" label={t("管理本机引擎", "Manage engines")} title={t("管理本机引擎 ↗", "Manage engines ↗")} link disabled={saving()} press={manage} /></View>
      </View>
      <Scroll style={{ flex: 1, minWidth: 0 }} contentStyle={{ gap: 12, paddingBottom: 4 }}>
        <View style={{ ...row, flexWrap: "wrap", gap: 8 }}><Text style={{ fontSize: 19, fontWeight: "600", color: color.ink }}>{name(draft().kernel)}</Text>
          <Text style={{ fontSize: 12, color: modelUnavailable() || catalog().kind === "error" ? color.error : catalog().kind === "ready" ? color.green : color.muted }}>{`● ${statusText()}`}</Text>
        </View>
        <Choice id="engine-model" label={t("模型", "Model")} items={modelChoices()} value={currentKey()} change={chooseModel} disabled={saving() || modelChoices().length === 1} />
        <If when={(currentModel()?.efforts.length ?? 0) > 0}><Choice id="engine-effort" label={t("思考强度", "Reasoning effort")} items={effortChoices()} value={draft().thinkingEffort || "default"} disabled={saving()} change={v => patch({ thinkingEffort: v === "default" ? "" : v })} /></If>
        <If when={modelUnavailable()}><Text style={{ fontSize: 13, color: color.error }}>{t("所选模型已不可用。请选择其他模型或使用引擎默认模型。", "This model is unavailable. Choose another model or the engine default.")}</Text></If>
        <If when={problem()}><View style={{ alignItems: "flex-start", gap: 6 }}><Text style={{ fontSize: 13, color: color.error }}>{localizeError(problem())}</Text><Command id="engine-retry" label={t("重新验证", "Check again")} link disabled={saving()} press={() => { void probe(); }} /></View></If>
        <If when={error() || scanError()}><Text style={{ fontSize: 13, color: color.error }}>{localizeError(error() || scanError())}</Text></If>
      </Scroll>
    </View>
    <View style={{ ...row, flexWrap: "wrap", justifyContent: "flex-end", borderTopWidth: 1, borderColor: color.line, paddingTop: 12 }}>
      <Command id="engine-cancel" label={t("取消", "Cancel")} disabled={saving()} press={dismiss} />
      <Command id="engine-apply" label={saving() ? t("正在验证…", "Checking…") : draft().kernel === original.kernel ? t("验证并保存", "Check and save") : t(`切换到 ${name(draft().kernel)}`, `Switch to ${name(draft().kernel)}`)} primary disabled={saving() || modelUnavailable()} press={() => { void apply(); }} />
    </View>
  </Dialog></If>;
}
