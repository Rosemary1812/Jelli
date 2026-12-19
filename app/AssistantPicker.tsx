import { t, localizeError } from "./i18n";
import { Canvas, Path2D, Scroll, Text, View, cleanup, signal } from "nsh";
import { Button } from "nsh/base";
import type { Personal } from "personal/native";
import { AgentMark } from "./AgentMark";
import { modelId } from "./AgentEngineEditor";
import { kernelLabels } from "./engine-labels";
import { c, dark, row } from "./palette";

type Settings = Awaited<ReturnType<typeof Personal.snapshot>>["settings"];
type Engine = Awaited<ReturnType<typeof Personal.localEngines>>[number];
type Model = Awaited<ReturnType<typeof Personal.engineModels>>[number];
export type AssistantChoice = Parameters<typeof Personal.createAssistant>[3];
type Selection = AssistantChoice & { name: string; label: string };
const muted = () => dark() ? "#b5b5be" : "#71737b";

function providerMark(provider: string) {
  const brands: Record<string, string> = {
    openai: "codex", "openai-codex": "codex", anthropic: "claude", google: "gemini",
    "google-vertex": "gemini", xai: "grok", "github-copilot": "copilot", deepseek: "dsh",
  };
  return brands[provider] ?? provider;
}

function Option(p: { id: string; label: string; brand?: string; selected: boolean; press: () => void }) {
  return <Button testID={p.id} accessibilityLabel={p.label} selected={p.selected} onPress={p.press}
    hoverStyle={{ opacity: 0.75 }} focusVisibleStyle={{ borderBottomWidth: 1, borderColor: c.accent }}
    style={{ ...row, height: 41, gap: 6 }}>
    <If when={p.brand}>{brand => <AgentMark engine={brand()} size={16} />}</If>
    <Text style={{ flex: 1, numberOfLines: 1, fontSize: 13, fontWeight: p.selected ? "700" : "400",
      color: p.selected ? (dark() ? c.text : "#27262b") : muted() }}>{p.label}</Text>
  </Button>;
}

export function AssistantPicker(p: {
  client: typeof Personal;
  kernel: string; expanded: boolean; saving: boolean;
  expand: (open: boolean) => void; change: (choice: AssistantChoice) => void;
}) {
  const initial: Selection = { engine: "", kernel: p.kernel, name: kernelLabels[p.kernel] ?? p.kernel,
    model: "", provider: "", label: "", overrideModel: false };
  const chosen = signal(initial), engines = signal<Engine[]>([]), models = signal<Model[]>([]);
  const loading = signal(false), problem = signal(""), scanFailed = signal(false);
  let active = true, generation = 0;
  cleanup(() => { active = false; });
  const main = p.client.snapshot("").then(({ settings }) => {
    if (!active) return;
    initial.name = settings.kernel === "custom" ? settings.acpName : initial.name;
    initial.model = modelId(settings);
    initial.provider = settings.kernel === "pi" ? settings.provider : "";
    if (!chosen().engine && !chosen().overrideModel) chosen.set({ ...initial });
    return settings;
  }).catch(() => undefined);

  async function discover() {
    try {
      const list = await p.client.localEngines();
      const settings = await main;
      if (active) engines.set(list.filter(e => e.kernel === "custom"
        ? !(p.kernel === "custom" && e.command === settings?.acpCommand && e.name === settings.acpName
          && JSON.stringify(e.args) === JSON.stringify(settings.acpArgs))
        : e.detected && e.kernel !== p.kernel));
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
        codexModel: "", provider: "", model: "",
        ...(e.kernel === "custom" ? { acpCommand: e.command, acpArgs: e.args, acpName: e.name } : {}) } : original;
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
  function choose(m?: Model) {
    select({ ...chosen(), overrideModel: true, model: m?.id ?? "", label: m?.label ?? "", provider: m?.provider ?? "" });
    p.expand(false);
  }
  const summary = () => chosen().label || chosen().model || t("默认模型", "Default model");
  return <If when={p.expanded} else={
    <Button testID="create-engine" accessibilityLabel={chosen().name + " · " + summary()} disabled={p.saving}
      onPress={() => { p.expand(true); void load(); }}
      style={{ ...row, alignSelf: "center", maxWidth: "100%", paddingHorizontal: 18, gap: 7, height: 38, borderRadius: 19, marginBottom: 14, backgroundColor: c.card }}>
      <Text style={{ color: muted(), fontSize: 14, flexShrink: 1, numberOfLines: 1 }}>{chosen().name}</Text>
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
        <Scroll style={{ width: "45%" }}>
          <Option id="create-main" brand={p.kernel} label={chosen().engine ? initial.name : chosen().name}
            selected={!chosen().engine} press={() => switchTo()} />
          <Each of={engines()} key={e => e.id}>{e =>
            <Option id={"create-kernel-" + e().id} brand={e().kernel} label={e().name}
              selected={chosen().engine === e().id} press={() => switchTo(e())} />}
          </Each>
          <If when={scanFailed()}><Text style={{ fontSize: 12, color: muted() }}>{t("其他内核读取失败", "Could not load other engines")}</Text></If>
        </Scroll>
        <Scroll style={{ flex: 1 }}>
          <Option id="create-default" label={t("默认模型", "Default model")} selected={!chosen().model} press={() => choose()} />
          <If when={loading()}><Text style={{ fontSize: 12, color: muted() }}>{t("正在读取模型…", "Loading models…")}</Text></If>
          <If when={problem()}>
            <Text style={{ fontSize: 12, color: muted(), numberOfLines: 3 }}>{localizeError(problem())}</Text>
            <Button accessibilityLabel={t("重试", "Retry")} onPress={() => { void load(); }}><Text style={{ color: c.accent, fontSize: 13 }}>{t("重试", "Retry")}</Text></Button>
          </If>
          <Each of={models()} key={m => JSON.stringify([m.provider, m.id])}>{m =>
            <Option id={"create-model-" + m().provider + "-" + m().id} label={m().label}
              brand={m().provider ? providerMark(m().provider) : undefined} selected={matches(m())} press={() => choose(m())} />}
          </Each>
        </Scroll>
      </View>
    </View>
  </If>;
}
