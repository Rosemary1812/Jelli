import { t, localizeError } from "./i18n";
import { Canvas, Path2D, Scroll, Text, View, cleanup, signal } from "nsh";
import { Button } from "nsh/base";
import type { Jelli } from "jelli/native";
import { EngineOption, PiAuth } from "./EngineOption";
import { modelId } from "./AgentEngineEditor";
import { engineChoices, kernelLabels, usesOpenAi } from "./engine-labels";
import { c, dark, row } from "./palette";

type Settings = Awaited<ReturnType<typeof Jelli.snapshot>>["settings"];
type Engine = Awaited<ReturnType<typeof Jelli.localEngines>>[number];
type Model = Awaited<ReturnType<typeof Jelli.engineModels>>[number];
export type AssistantChoice = Parameters<typeof Jelli.createAssistant>[3];
type Selection = AssistantChoice & { name: string; label: string };
const muted = () => dark() ? "#b5b5be" : "#71737b";

export function AssistantPicker(p: {
  client: typeof Jelli;
  kernel: string; expanded: boolean; saving: boolean;
  expand: (open: boolean) => void; change: (choice: AssistantChoice) => void;
}) {
  const initial: Selection = { engine: "", kernel: p.kernel, name: kernelLabels[p.kernel] ?? p.kernel,
    model: "", provider: "", label: "", overrideModel: false };
  const chosen = signal(initial), engines = signal<Engine[]>([]), models = signal<Model[]>([]);
  const mainDisabled = signal(false);
  const loading = signal(false), problem = signal(""), scanFailed = signal(false);
  const showPiAuth = signal(false);
  let active = true, generation = 0;
  cleanup(() => { active = false; });
  const main = p.client.snapshot("").then(({ settings }) => {
    if (!active) return;
    initial.name = settings.kernel === "custom" ? settings.acpName : initial.name;
    initial.model = modelId(settings);
    showPiAuth.set(usesOpenAi(settings));
    initial.provider = settings.kernel === "pi" ? settings.provider : "";
    if (!chosen().engine && !chosen().overrideModel) chosen.set({ ...initial });
    return settings;
  }).catch(() => undefined);

  async function discover() {
    try {
      const settings = await main;
      const { list, showPiAuth: canChoose } = await engineChoices(p.client, settings);
      if (!active) return;
      showPiAuth.set(canChoose);
      const isMain = (e: Engine) => e.kernel === p.kernel &&
        (e.kernel !== "custom" ||
        (e.command === settings?.acpCommand && e.name === settings.acpName &&
          JSON.stringify(e.args) === JSON.stringify(settings.acpArgs)));
      mainDisabled.set(list.some(e => isMain(e) && !e.enabled));
      engines.set(list.filter(e => e.enabled && (e.kernel === "custom" || e.detected) && !isMain(e)));
    } catch { if (active) scanFailed.set(true); }
  }
  void discover();

  const matches = (m: Model) => m.id === chosen().model && (chosen().kernel !== "pi" || m.provider === chosen().provider);
  async function load() {
    const request = ++generation;
    loading.set(true); problem.set(""); models.set([]);
    try {
      const original = await main;
      if (!active || request !== generation) return;
      if (!original) throw new Error(t("无法读取主 Agent 配置", "Could not load the main agent settings"));
      const pick = chosen();
      const e = engines().find(item => item.id === pick.engine);
      const settings: Settings = e ? { ...original, kernel: e.kernel, thinkingEffort: "", acpModel: e.model,
        codexModel: "", provider: pick.provider, model: "",
        ...(e.kernel === "custom" ? { acpCommand: e.command, acpArgs: e.args, acpName: e.name } : {}) } :
        pick.kernel === "pi" && pick.overrideModel
          ? { ...original, provider: pick.provider, model: pick.model, thinkingEffort: "" }
          : original;
      const list = await p.client.engineModels("", settings);
      if (!active || request !== generation) return;
      models.set(list);
      const current = list.find(matches);
      if (current) chosen.set({ ...chosen(), label: current.label });
    } catch (err) {
      if (active && request === generation) problem.set(String(err));
    } finally { if (active && request === generation) loading.set(false); }
  }
  function select(next: Selection) {
    chosen.set(next);
    p.change(next);
  }
  function switchTo(e?: Engine) {
    select(e ? { name: e.name, kernel: e.kernel, engine: e.id, model: e.model, label: "", provider: "",
      overrideModel: e.kernel !== "custom" } : { ...initial });
    void load();
  }
  function choosePiAuth(api: boolean) {
    if (api === usesOpenAi(chosen())) return;
    const restore = !chosen().engine && usesOpenAi(initial) === api;
    select(restore ? { ...initial } : { ...chosen(), provider: api ? "openai" : "", model: "", label: "", overrideModel: true });
    void load();
  }
  function choose(m?: Model) {
    select({ ...chosen(), overrideModel: true, model: m?.id ?? "", label: m?.label ?? "", provider: usesOpenAi(chosen()) ? "openai" : m?.provider ?? "" });
    p.expand(false);
  }
  const disabled = () => mainDisabled() && !chosen().engine;
  const chosenName = () => usesOpenAi(chosen()) ? "Pi · OpenAI API" : chosen().name;
  const summary = () => disabled() ? t("已停用", "Disabled") : chosen().label || chosen().model || t("默认模型", "Default model");
  return <If when={p.expanded} else={
    <Button testID="create-engine" accessibilityLabel={chosenName() + " · " + summary()} disabled={p.saving}
      onPress={() => { p.expand(true); void load(); }}
      style={{ ...row, alignSelf: "center", maxWidth: "100%", paddingHorizontal: 18, gap: 7, height: 38, borderRadius: 19, marginBottom: 14, backgroundColor: c.card }}>
      <Text style={{ color: muted(), fontSize: 14, flexShrink: 1, numberOfLines: 1 }}>{chosenName()}</Text>
      <Text style={{ color: muted(), fontSize: 14 }}>·</Text>
      <Text style={{ color: c.text, fontSize: 14, fontWeight: "600", flexShrink: 1, numberOfLines: 1 }}>{summary()}</Text>
      <Canvas style={{ width: 12, height: 12 }} draw={ctx => {
        ctx.strokeStyle = muted(); ctx.lineWidth = 1.5; ctx.stroke(new Path2D("M2 4L6 8L10 4"));
      }} />
    </Button>}>
    <View style={{ flex: 1, minHeight: 0, marginTop: 12, marginBottom: 12, pointerEvents: p.saving ? "none" : "auto" }}>
      <View style={{ ...row, height: 40, borderBottomWidth: 1, borderColor: dark() ? c.line : "#dcdcdf" }}>
        <Text style={{ width: "45%", fontSize: 12, color: muted() }}>{t("内核", "Engine")}</Text>
        <Text style={{ flex: 1, fontSize: 12, color: muted() }}>{t("模型", "Model")}</Text>
        <Button accessibilityLabel={t("收起模型选择", "Close model picker")} onPress={() => p.expand(false)} style={{ width: 28, height: 32, justifyContent: "center", alignItems: "center" }}>
          <Text style={{ fontSize: 18, color: muted() }}>×</Text>
        </Button>
      </View>
      <View style={{ ...row, flex: 1, alignItems: "stretch" }}>
        <Scroll style={{ width: "45%" }} contentStyle={{ paddingRight: 12 }}>
          <EngineOption id="create-main" brand={p.kernel} label={mainDisabled() ? initial.name + t(" · 已停用", " · Disabled") : (chosen().engine ? initial.name : chosen().name)} disabled={mainDisabled()}
            selected={!chosen().engine} press={() => switchTo()} />
          <If when={!chosen().engine && p.kernel === "pi" && showPiAuth()}>
            <PiAuth prefix="create" disabled={mainDisabled() || p.saving} api={usesOpenAi(chosen())} change={choosePiAuth} />
          </If>
          <Each of={engines()} key={e => e.id}>{e =>
            <View>
              <EngineOption id={"create-kernel-" + e().id} brand={e().kernel} label={e().name}
                selected={chosen().engine === e().id} press={() => switchTo(e())} />
              <If when={chosen().engine === e().id && e().kernel === "pi" && showPiAuth()}>
                <PiAuth prefix="create" disabled={p.saving} api={usesOpenAi(chosen())} change={choosePiAuth} />
              </If>
            </View>}
          </Each>
          <If when={scanFailed()}><Text style={{ fontSize: 12, color: muted() }}>{t("其他内核读取失败", "Could not load other engines")}</Text></If>
        </Scroll>
        <Scroll style={{ flex: 1 }} contentStyle={{ paddingRight: 12 }}>
          <EngineOption id="create-default" disabled={disabled()} label={t("默认模型", "Default model")} selected={!chosen().model} press={() => choose()} />
          <If when={loading()}><Text style={{ fontSize: 12, color: muted() }}>{t("正在读取模型…", "Loading models…")}</Text></If>
          <If when={problem()}>
            <Text style={{ fontSize: 12, color: muted(), numberOfLines: 3 }}>{localizeError(problem())}</Text>
            <Button accessibilityLabel={t("重试", "Retry")} onPress={() => { void load(); }}><Text style={{ color: c.accent, fontSize: 13 }}>{t("重试", "Retry")}</Text></Button>
          </If>
          <Each of={models()} key={m => JSON.stringify([m.provider, m.id])}>{m =>
            <EngineOption id={"create-model-" + m().provider + "-" + m().id} label={m().label}
              selected={matches(m())} press={() => choose(m())} />}
          </Each>
        </Scroll>
      </View>
    </View>
  </If>;
}
