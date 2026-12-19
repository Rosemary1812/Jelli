import { t, localizeError } from "./i18n";
import { computed, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { Personal } from "personal/native";
import { c, row } from "./palette";
import { Note, SettingButton, SettingField } from "./SettingsControls";

type LocalEngine = Awaited<ReturnType<typeof Personal.localEngines>>[number];
type Diagnosis = { kind: "running" } | { kind: "success" } | { kind: "failed"; reason: string };
type Page = { kind: "list" } | { kind: "detail"; id: string } | { kind: "edit"; engine?: LocalEngine };

function EngineForm(p: { client: typeof Personal; engine?: LocalEngine; cancel: () => void; saved: (id: string) => void }) {
  const name = signal(p.engine?.name ?? ""), command = signal(p.engine?.command ?? "");
  const args = signal(JSON.stringify(p.engine?.args ?? [])), model = signal(p.engine?.model ?? "");
  const error = signal(""), saving = signal(false);
  async function save() {
    if (saving()) return;
    error.set("");
    if (!name().trim() || !command().trim()) { error.set(t("请填写连接名称和可执行文件。", "Enter a connection name and executable.")); return; }
    let parsed: unknown;
    try { parsed = JSON.parse(args()); } catch { error.set(t("启动参数须为 JSON 字符串数组，例如 [\"--acp\"]。", "Enter arguments as a JSON array of strings, e.g. [\"--acp\"].")); return; }
    if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === "string")) {
      error.set(t("每个启动参数都须为字符串。", "Each argument must be a string.")); return;
    }
    saving.set(true);
    try { p.saved(await p.client.saveLocalEngine(p.engine?.id ?? "", name().trim(), command().trim(), parsed, model().trim())); }
    catch (e) { error.set(String(e)); }
    finally { saving.set(false); }
  }
  return <Scroll style={{ flex: 1 }} contentStyle={{ gap: 11 }}>
    <SettingField label={t("连接名称", "Connection name")} value={name()} change={name.set} />
    <SettingField label={t("可执行文件", "Executable")} value={command()} change={command.set} placeholder={t("命令或绝对路径", "Command or absolute path")} />
    <SettingField label={t("启动参数（JSON 数组）", "Arguments (JSON array)")} value={args()} change={args.set} placeholder='["--acp"]' />
    <SettingField label={t("默认模型（可选）", "Default model (optional)")} value={model()} change={model.set} />
    <If when={error()}><Note error text={localizeError(error())} /></If>
    <View style={{ ...row, justifyContent: "flex-end" }}>
      <SettingButton label={t("取消编辑", "Cancel")} disabled={saving()} onPress={p.cancel} />
      <SettingButton label={t("保存连接", "Save connection")} disabled={saving()} selected onPress={() => { void save(); }} />
    </View>
  </Scroll>;
}

export function LocalEngines(p: { client: typeof Personal; }) {
  const engines = signal<LocalEngine[]>([]), page = signal<Page>({ kind: "list" });
  const scanning = signal(false), error = signal(""), showMissing = signal(false);
  let scanNumber = 0;
  const diagnoses = signal<Record<string, Diagnosis>>({});
  const selected = computed(() => { const current = page(); return current.kind === "detail" ? engines().find(e => e.id === current.id) : undefined; });
  const edited = () => { const current = page(); return current.kind === "edit" ? current.engine : undefined; };
  const visible = () => engines().filter(engine => engine.detected || engine.kernel === "custom");
  const missing = () => engines().filter(engine => !engine.detected && engine.kernel !== "custom");
  function status(engine: LocalEngine) {
    const result = diagnoses()[engine.id];
    if (result?.kind === "running") return t("诊断中…", "Checking…");
    if (result?.kind === "success") return t("连接可用", "Connected");
    if (result?.kind === "failed") return t("连接失败", "Connection failed");
    return engine.detected ? t("已发现 · 待诊断", "Detected · Unchecked") : t("未找到程序", "Not found");
  }
  async function scan(focus = "") {
    if (scanning()) return;
    scanNumber++; scanning.set(true); error.set(""); diagnoses.set({});
    try {
      engines.set(await p.client.localEngines());
      if (focus) page.set({ kind: "detail", id: focus });
    } catch (e) { error.set(String(e)); }
    finally { scanning.set(false); }
  }
  function list() { page.set({ kind: "list" }); }
  function inspect(engine: LocalEngine) { page.set({ kind: "detail", id: engine.id }); }
  async function diagnose(engine: LocalEngine) {
    if (diagnoses()[engine.id]?.kind === "running") return;
    const scanAtStart = scanNumber;
    const record = (result: Diagnosis) => {
      if (scanAtStart === scanNumber) diagnoses.set({ ...diagnoses(), [engine.id]: result });
    };
    record({ kind: "running" });
    try { await p.client.diagnoseLocalEngine(engine.id); record({ kind: "success" }); }
    catch (e) { record({ kind: "failed", reason: String(e) }); }
  }
  function EngineRow(p: { item: LocalEngine }) {
    return <Button accessibilityLabel={t(`查看 ${p.item.name}`, `View ${p.item.name}`)} onPress={() => inspect(p.item)} hoverStyle={{ backgroundColor: c.bubble }}
      style={{ ...row, paddingVertical: 13, paddingHorizontal: 4, borderBottomWidth: 1, borderColor: c.line }}>
      <View style={{ flex: 1, gap: 3 }}><Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{p.item.name}</Text>
        <Text style={{ color: c.muted, fontSize: 12 }}>{p.item.kernel === "custom" ? t("自定义 ACP", "Custom ACP") : t("本机 CLI", "Local CLI")}</Text></View>
      <Text style={{ color: c.muted, fontSize: 12 }}>{status(p.item)}   ›</Text>
    </Button>;
  }
  const reason = () => { const result = diagnoses()[selected()?.id ?? ""]; return result?.kind === "failed" ? result.reason : ""; };
  void scan();
  return <View style={{ flex: 1, gap: 8 }}>
    <If when={error()}><Note text={localizeError(error())} error /></If>
    <If when={page().kind === "list"}><View style={{ ...row, flexWrap: "wrap" }}>
      <View style={{ flex: 1 }}><Note text={t("此 Mac 上的连接可供所有 Agent 使用。", "All agents can use connections on this Mac.")} /></View>
      <SettingButton label={t("重新检测", "Scan again")} disabled={scanning()} text={scanning() ? t("检测中…", "Scanning…") : t("重新检测", "Scan again")} onPress={() => { void scan(); }} /></View>
      <Scroll testID="local-engine-list" style={{ flex: 1 }} contentStyle={{ gap: 3 }}>
        <Each of={visible()} key={engine => engine.id}>{engine => <EngineRow item={engine()} />}</Each>
        <If when={!scanning() && !error() && !visible().length}><Note text={t("未发现已安装的引擎。", "No installed engines found.")} /></If>
        <View style={{ alignItems: "flex-start", paddingVertical: 5 }}>
          <SettingButton label={t("添加自定义 ACP 引擎", "Add custom ACP engine")} text={t("＋ 添加自定义 ACP 引擎", "＋ Add custom ACP engine")} disabled={scanning()} onPress={() => page.set({ kind: "edit" })} />
          <If when={missing().length > 0}><SettingButton label={t("未安装的引擎", "Missing engines")} text={t(`${showMissing() ? "收起" : "查看"}未安装的引擎（${missing().length}）`, `${showMissing() ? "Hide" : "Show"} missing engines (${missing().length})`)} onPress={() => showMissing.set(!showMissing())} /></If>
        </View>
        <If when={showMissing()}><Each of={missing()} key={engine => engine.id}>{engine => <EngineRow item={engine()} />}</Each></If>
      </Scroll>
    </If>
    <If when={selected()}>{engine => <Scroll style={{ flex: 1 }} contentStyle={{ gap: 12 }}>
      <View style={{ alignItems: "flex-start" }}><SettingButton label={t("返回引擎列表", "Back to engine list")} text={t("‹ 本机引擎", "‹ Local engines")} onPress={list} /></View>
      <Text style={{ fontSize: 18, fontWeight: "600", color: c.text }}>{engine().name}</Text>
      <Note text={engine().path || engine().command} />
      <If when={engine().args.length > 0}><Note text={t(`启动参数  ${JSON.stringify(engine().args)}`, `Arguments  ${JSON.stringify(engine().args)}`)} /></If>
      <If when={engine().model}><Note text={t(`默认模型  ${engine().model}`, `Default model  ${engine().model}`)} /></If>
      <Text style={{ fontSize: 14, color: c.text }}>{status(engine())}</Text>
      <If when={reason()}><Note error text={localizeError(reason())} /></If>
      <View style={{ ...row, flexWrap: "wrap" }}><SettingButton label={t("诊断连接", "Test connection")} disabled={diagnoses()[engine().id]?.kind === "running"} selected onPress={() => { void diagnose(engine()); }} />
        <If when={engine().kernel === "custom"}><SettingButton label={t("编辑连接", "Edit connection")} onPress={() => page.set({ kind: "edit", engine: engine() })} /></If></View>
    </Scroll>}</If>
    <If when={page().kind === "edit"}><EngineForm client={p.client} engine={edited()} cancel={() => { const current = edited(); if (current) inspect(current); else list(); }}
      saved={id => { list(); void scan(id); }} /></If>
  </View>;
}
