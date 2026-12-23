import { ActionTip, keys } from "./Shortcuts";
import { t, localizeError } from "./i18n";
import { c } from "./palette";
import { cleanup, colorScheme, effect, keymap, Scroll, signal, Text, View, type ViewStyle } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import type { Jelli } from "jelli/native";
import { engineChoices, kernelLabels, usesOpenAi } from "./engine-labels";
import { EngineOption, PiAuth } from "./EngineOption";
import { EffortSlider } from "./EffortSlider";
import { Avatar } from "./Avatar";
import type { Mascot } from "./sea-mascots";

type Settings = Awaited<ReturnType<typeof Jelli.snapshot>>["settings"];
type Models = Awaited<ReturnType<typeof Jelli.engineModels>>;
type Model = Models[number];
type Catalog = { kind: "loading" } | { kind: "ready"; models: Models } | { kind: "error"; message: string };

type LocalEngine = Awaited<ReturnType<typeof Jelli.localEngines>>[number];
function engineName(settings: Settings) {
  const { kernel, acpName: custom } = settings;
  return kernel === "custom" && custom.trim() ? custom.trim() : kernelLabels[kernel] ?? kernel;
}
export function modelId(s: Settings) {
  if (s.kernel === "pi") return s.model;
  if (s.kernel === "codex") return s.codexModel;
  return s.kernel === "claude" ? "" : s.acpModel;
}
export function engineSummary(s: Settings) {
  return `${usesOpenAi(s) ? "Pi · OpenAI API" : engineName(s)} · ${modelId(s) || t("默认模型", "Default model")}`;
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
  get error() { return dark() ? "#f7b5a8" : "#9a4036"; },
};
const row: ViewStyle = { flexDirection: "row", alignItems: "center", gap: 10 };

function Command(p: { id: string; closesPanel?: boolean; label: string; title?: string; disabled?: boolean; primary?: boolean; link?: boolean; inset?: boolean; press: () => void }) {
  return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={p.press}
    tooltip={p.closesPanel ? <ActionTip label={p.label} shortcut={keys.close} onEscape={p.press} /> : undefined}
    hoverStyle={{ backgroundColor: p.primary ? c.accentHover : color.selected }} focusVisibleStyle={{ borderWidth: 2, borderColor: color.link }}
    style={{ alignItems: "center", justifyContent: "center", minHeight: 34, paddingHorizontal: p.inset ? 8 : p.link ? 0 : 14,
      borderRadius: 17, backgroundColor: p.primary ? c.muted : "transparent", opacity: p.disabled ? 0.5 : 1 }}>
    <Text style={{ fontSize: 13, fontWeight: "500", color: p.primary ? c.onAccent : p.link ? color.muted : color.ink }}>{p.title ?? p.label}</Text>
  </Button>;
}

export function AgentEngineEditor(p: { client: typeof Jelli; agentId: string; value: Settings; photo?: string; mascot: Mascot; tint: string; viewport: { width: number; height: number }; manage: (resume: () => void) => void; refresh: () => Promise<void>; close: () => void }) {
  const id = p.agentId, original = p.value;
  const draft = signal<Settings>({ ...original });
  const managing = signal(false);
  const engines = signal<LocalEngine[]>([]);
  const scanError = signal("");
  const catalog = signal<Catalog>({ kind: "loading" }), saving = signal(false), error = signal("");
  const showPiAuth = signal(usesOpenAi(original));
  let active = true, generation = 0;
  cleanup(() => { active = false; });
  const width = () => Math.min(474, p.viewport.width - 32);
  const height = () => Math.min(426, p.viewport.height - 32);
  const query = signal("");
  const models = (): Models => { const c = catalog(); return c.kind === "ready" ? c.models : []; };
  const modelKey = (m: Model) => JSON.stringify([m.provider, m.id]);
  const currentModel = () => models().find(m => m.id === modelId(draft()) && (draft().kernel !== "pi" || m.provider === draft().provider));
  const modelUnavailable = () => catalog().kind === "ready" && Boolean(modelId(draft())) && !currentModel();
  const currentKey = () => { const m = currentModel(); return m ? modelKey(m) : modelId(draft()) || "default"; };
  const filteredModels = () => {
    const search = query().trim().toLowerCase();
    return models().map((m, index) => ({
      key: modelKey(m), index, title: m.label,
    })).filter(m => m.title.toLowerCase().includes(search));
  };
  function matches(engine: LocalEngine, settings: Settings) {
    return engine.kernel === settings.kernel && (engine.kernel !== "custom" ||
      (engine.command === settings.acpCommand && engine.name === settings.acpName && JSON.stringify(engine.args) === JSON.stringify(settings.acpArgs)));
  }
  const disabledDraft = () => engines().some(e => matches(e, draft()) && !e.enabled);
  function choices() {
    const list = engines().filter(engine => (engine.enabled && (engine.detected || engine.kernel === "custom")) || matches(engine, original));
    if (!list.some(engine => matches(engine, original))) {
      list.unshift({ id: original.kernel, kernel: original.kernel, name: engineName(original),
        command: original.acpCommand, args: original.acpArgs, model: modelId(original), path: "", enabled: true, detected: false });
    }
    return list;
  }
  function patch(values: Partial<Settings>) { draft.set({ ...draft(), ...values }); error.set(""); }
  async function discover() {
    scanError.set("");
    try {
      const available = await engineChoices(p.client, original);
      if (!active) return;
      engines.set(available.list);
      showPiAuth.set(available.showPiAuth || usesOpenAi(draft()));
    }
    catch (e) { if (active) scanError.set(String(e)); }
  }
  async function probe() {
    query.set("");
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
        model: previous ? original.model : "",
        provider: previous ? original.provider : "",
        ...(engine.kernel === "custom" ? { acpName: engine.name, acpCommand: engine.command, acpArgs: engine.args } : {}) });
    }
    void probe();
  }
  function choosePiAuth(api: boolean) {
    if (saving() || api === usesOpenAi(draft())) return;
    const restore = original.kernel === "pi" && usesOpenAi(original) === api;
    patch({ provider: restore ? original.provider : api ? "openai" : "",
      model: restore ? original.model : "", thinkingEffort: restore ? original.thinkingEffort : "" });
    void probe();
  }
  function chooseModel(key: string) {
    if (saving() || key === currentKey()) return;
    const m = models().find(option => modelKey(option) === key);
    if (!m && key !== "default") return;
    const value = m?.id ?? "";
    const kernel = draft().kernel;
    if (kernel === "pi") patch({ model: value, provider: usesOpenAi(draft()) ? "openai" : m?.provider ?? "", thinkingEffort: "" });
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
    if (saving() || disabledDraft() || modelUnavailable()) return;
    saving.set(true); error.set("");
    try {
      await p.client.switchEngine(id, draft());
      if (active) await p.refresh();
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
    return <View>
      <EngineOption id={`engine-choice-${engine().id}`} label={engine().enabled ? engine().name : engine().name + t(" · 已停用", " · Disabled")}
        brand={engine().kernel} selected={selected()} current={matches(engine(), original)}
        disabled={saving() || !engine().enabled} press={() => chooseEngine(engine())} />
      <If when={selected() && engine().kernel === "pi" && showPiAuth()}>
        <PiAuth prefix="engine" disabled={saving() || !engine().enabled} api={usesOpenAi(draft())} change={choosePiAuth} />
      </If>
    </View>;
  }
  const problem = () => { const c = catalog(); return c.kind === "error" ? c.message : ""; };
  const pad = () => width() < 440 ? 14 : 26;
  return <If when={!managing()}><Dialog testID="engine-dialog" accessibilityLabel={t(`${original.name}的运行引擎`, `Engine for ${original.name}`)}
    closeOnEscape={false} closeOnBackdropPress={!saving()} onOpenChange={e => { if (!e.open) dismiss(); }}
    backdropStyle={{ backgroundColor: "#181b213c" }} style={{ position: "absolute", left: (p.viewport.width - width()) / 2,
      top: (p.viewport.height - height()) / 2, width: width(), height: height(), paddingHorizontal: pad(), paddingVertical: 22, borderWidth: 1,
      borderRadius: 20, borderColor: color.line, backgroundColor: color.card, gap: 12 }}>
    <View style={{ ...row, gap: 10 }}>
      <View style={{ width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: dark() ? color.field : "#f7ece6" }}>
        <Avatar name={original.name} size={34} photo={p.photo} mascot={p.mascot} tint={p.tint} state="idle" static />
      </View>
      <Text style={{ flexShrink: 1, minWidth: 0, fontSize: 18, fontWeight: "600", color: color.ink, numberOfLines: 1 }}>{t(`${original.name}的运行引擎`, `Engine for ${original.name}`)}</Text>
      <If when={catalog().kind === "loading"}><Text style={{ fontSize: 12, color: color.muted }}>{t("正在检查…", "Checking…")}</Text></If>
      <If when={catalog().kind === "error" || modelUnavailable()}>
        <Text style={{ fontSize: 12, color: color.error }}>{modelUnavailable() ? t("模型不可用", "Model unavailable") : t("连接失败", "Connection failed")}</Text>
      </If>
      <View style={{ flex: 1 }} />
      <Command id="engine-close" closesPanel label={t("关闭引擎编辑器", "Close engine editor")} title="×" link disabled={saving()} press={dismiss} />
    </View>
    <View style={{ ...row, height: 30, borderBottomWidth: 1, borderColor: color.line }}>
      <Text style={{ width: "47%", fontSize: 12, color: color.muted }}>{t("引擎", "Engine")}</Text>
      <Text style={{ fontSize: 12, color: color.muted }}>{t("模型", "Model")}</Text>
    </View>
    <View style={{ flex: 1, flexDirection: "row", gap: 8 }}>
      <Scroll style={{ width: "47%" }}><Each of={choices()} key={engine => engine.id}>{engineRow}</Each></Scroll>
      <View style={{ flex: 1, minWidth: 0 }}>
        <If when={models().length >= 12}>
          <Input testID="engine-search" accessibilityLabel={t("搜索模型", "Search models")} placeholder={t("搜索模型", "Search models")} value={query()} onChange={e => query.set(e.value)}
            style={{ height: 30, fontSize: 13, color: c.text, backgroundColor: c.well, borderRadius: 8, paddingHorizontal: 8 }} />
        </If>
        <Scroll testID="engine-model" style={{ flex: 1 }}>
          <EngineOption id="engine-model-default" label={t("默认模型", "Default model")} selected={currentKey() === "default"} disabled={saving()} press={() => chooseModel("default")} />
          <If when={modelUnavailable()}><Text style={{ fontSize: 13, color: color.error }}>{t(`${modelId(draft())} 已不可用，请重新选择模型。`, `${modelId(draft())} is unavailable. Choose another model.`)}</Text></If>
          <Each of={filteredModels()} key={m => m.key}>{m =>
            <EngineOption id={`engine-model-${m().index}`} label={m().title} selected={currentKey() === m().key}
              disabled={saving()} press={() => chooseModel(m().key)} />}
          </Each>
          <If when={query().trim() && !filteredModels().length}><Text style={{ fontSize: 13, color: c.muted }}>{t("没有匹配的模型", "No matching models")}</Text></If>
          <If when={problem()}><Text style={{ fontSize: 13, color: color.error }}>{localizeError(problem())}</Text>
            <Command id="engine-retry" label={t("重新验证", "Check again")} link disabled={saving()} press={() => { void probe(); }} /></If>
        </Scroll>
      </View>
    </View>
    <If when={error() || scanError()}><Scroll style={{ maxHeight: 54 }}><Text style={{ fontSize: 13, color: color.error }}>{localizeError(error() || scanError())}</Text></Scroll></If>
    <If when={currentModel()?.efforts.length}>
      <View style={{ borderTopWidth: 1, borderColor: color.line, paddingTop: 4 }}>
        <EffortSlider efforts={currentModel()?.efforts ?? []} value={draft().thinkingEffort} disabled={saving()} change={v => patch({ thinkingEffort: v })} />
      </View>
    </If>
    <View style={{ ...row, flexWrap: "wrap", justifyContent: "flex-end" }}>
      <View style={{ flex: 1, alignItems: "flex-start" }}><Command id="engine-manage" label={t("管理本机引擎", "Manage engines")} title={t("管理本机引擎 ↗", "Manage engines ↗")} link inset disabled={saving()} press={manage} /></View>
      <Command id="engine-cancel" label={t("取消", "Cancel")} disabled={saving()} press={dismiss} />
      <Command id="engine-apply" label={saving() ? t("正在验证…", "Checking…") : draft().kernel === original.kernel ? t("验证并保存", "Check and save") : t(`切换到 ${engineName(draft())}`, `Switch to ${engineName(draft())}`)} primary disabled={saving() || disabledDraft() || modelUnavailable()} press={() => { void apply(); }} />
    </View>
  </Dialog></If>;
}
