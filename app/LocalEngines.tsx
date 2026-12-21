import { t, localizeError } from "./i18n";
import { cleanup, computed, reduceMotion, Scroll, type ScrollRef, signal, Text, View } from "nsh";
import { AgentMark } from "./AgentMark";
import { Button } from "nsh/base";
import type { Personal } from "personal/native";
import { c, row } from "./palette";
import { Note, SettingButton, SettingField, SettingSwitch } from "./SettingsControls";

type LocalEngine = Awaited<ReturnType<typeof Personal.localEngines>>[number];
type Diagnosis = { kind: "running" } | { kind: "success" } | { kind: "failed"; reason: string };
type Metadata = Awaited<ReturnType<typeof Personal.engineMetadata>>;
type Page = { kind: "list" } | { kind: "add" } | { kind: "edit"; engine?: LocalEngine };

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

export function LocalEngines(p: { client: typeof Personal }) {
  const engines = signal<LocalEngine[]>([]), page = signal<Page>({ kind: "list" });
  const selectedId = signal(""), expanded = signal(false), error = signal("");
  const scanning = signal(false), changing = signal(""), metadata = signal<Record<string, Metadata>>({});
  const diagnoses = signal<Record<string, Diagnosis>>({});
  const busy = () => scanning() || !!changing();
  const visible = computed(() => engines().filter(e => e.detected || e.kernel === "custom"));
  const selected = computed(() => visible().find(e => e.id === selectedId()) ?? visible()[0]);
  const edited = () => { const current = page(); return current.kind === "edit" ? current.engine : undefined; };
  let scroll: ScrollRef | undefined, active = true;
  cleanup(() => { active = false; });

  function inspect(id: string) {
    selectedId.set(id);
    expanded.set(false);
    scroll?.scrollToEnd({ animated: !reduceMotion() });
  }
  function current(engine: LocalEngine) {
    return active && engines().some(item => item === engine);
  }
  async function readMetadata(engine: LocalEngine) {
    if (!engine.enabled || !engine.detected || engine.kernel === "custom") return;
    try {
      const info = await p.client.engineMetadata(engine.id);
      if (current(engine)) metadata.set({ ...metadata(), [engine.id]: info });
    } catch {
      // Version and account information are optional, independent of a connection test.
      if (current(engine)) {
        const next = { ...metadata() };
        delete next[engine.id];
        metadata.set(next);
      }
    }
  }
  async function scan(focus = "") {
    if (busy()) return;
    scanning.set(true); error.set("");
    try {
      const next = await p.client.localEngines();
      if (!active) return;
      const results: Record<string, Diagnosis> = {};
      for (const item of next) {
        const old = engines().find(e => e.id === item.id);
        const result = diagnoses()[item.id];
        if (result && result.kind !== "running" && old && JSON.stringify(old) === JSON.stringify(item)) results[item.id] = result;
      }
      diagnoses.set(results);
      metadata.set({});
      engines.set(next);
      selectedId.set(focus || selected()?.id || "");
      if (focus) inspect(focus);
      for (const engine of next) void readMetadata(engine);
    } catch (e) { if (active) error.set(String(e)); }
    finally { if (active) scanning.set(false); }
  }
  async function toggle(engine: LocalEngine, enabled: boolean) {
    if (busy()) return;
    error.set(""); changing.set(engine.id);
    try {
      await p.client.setEngineEnabled(engine.id, enabled);
      if (!active) return;
      const updated = { ...engine, enabled };
      engines.set(engines().map(e => e.id === engine.id ? updated : e));
      const results = { ...diagnoses() };
      delete results[engine.id];
      diagnoses.set(results);
      if (enabled) await readMetadata(updated);
    } catch (e) { if (active) error.set(String(e)); }
    finally { if (active) changing.set(""); }
  }
  async function diagnose(engine: LocalEngine) {
    if (busy() || !engine.enabled || diagnoses()[engine.id]?.kind === "running") return;
    const record = (result: Diagnosis) => {
      if (current(engine)) diagnoses.set({ ...diagnoses(), [engine.id]: result });
    };
    record({ kind: "running" });
    try { await p.client.diagnoseLocalEngine(engine.id); record({ kind: "success" }); }
    catch (e) { record({ kind: "failed", reason: String(e) }); }
    if (current(engine)) void readMetadata(engine);
  }
  function status(engine: LocalEngine, detail = false) {
    if (!engine.enabled) return detail ? t("已停用。重新启用后可建立新连接。", "Disabled. Enable to allow new connections.") : t("已停用", "Disabled");
    if (!engine.detected) return t("未找到程序", "Not found");
    const result = diagnoses()[engine.id], info = metadata()[engine.id];
    if (result?.kind === "running") return t("正在测试连接…", "Testing connection…");
    if (result?.kind === "failed") return detail ? localizeError(result.reason) : t("连接失败，请重试", "Connection failed. Retry.");
    if (result?.kind === "success" && detail) return t("连接可用", "Connected");
    if (info?.auth === "required") return t("需要登录", "Sign in required");
    if (info?.auth === "authenticated") {
      const plan = info.plan.replace(/^(pro|plus|max|team|free|business|enterprise)$/i, name => name[0].toUpperCase() + name.slice(1));
      const subscription = engine.kernel === "codex" && plan ? "ChatGPT " + plan : plan;
      return [detail && info.account || t("已登录", "Signed in"), subscription].filter(Boolean).join(" · ");
    }
    if (result?.kind === "success") return t("连接可用", "Connected");
    return engine.kernel === "custom" ? t("自定义 ACP", "Custom ACP") : t("已安装", "Installed");
  }
  function warning(engine: LocalEngine) {
    return engine.enabled && (!engine.detected || diagnoses()[engine.id]?.kind === "failed" || metadata()[engine.id]?.auth === "required");
  }
  function Title(p: { item: LocalEngine; detail?: boolean }) {
    return <View style={{ ...row, justifyContent: p.detail ? "space-between" : "flex-start" }}>
      <Text style={{ color: c.text, fontSize: 14, fontWeight: "500", flexShrink: 1, numberOfLines: 1 }}>{p.item.name}</Text>
      <If when={metadata()[p.item.id]?.version}>{version =>
        <Text style={{ color: c.muted, fontSize: 12, maxWidth: "45%", numberOfLines: 1 }}>{"v" + version().replace(/^v/i, "")}</Text>}
      </If>
    </View>;
  }
  function EngineRow(p: { item: LocalEngine }) {
    const chosen = () => selected()?.id === p.item.id;
    return <View style={{ ...row, paddingRight: 13, borderBottomWidth: 1, borderColor: c.line, backgroundColor: chosen() ? c.bubble : c.card }}>
      <Button testID={"engine-row-" + p.item.id} accessibilityLabel={t(`查看 ${p.item.name}`, `View ${p.item.name}`)}
        selected={chosen()} onPress={() => inspect(p.item.id)} hoverStyle={{ backgroundColor: chosen() ? c.bubble : c.sidebar }}
        style={{ ...row, flex: 1, alignItems: "flex-start", paddingHorizontal: 15, paddingVertical: 12, gap: 12 }}>
        <AgentMark engine={p.item.kernel} size={18} />
        <View style={{ flex: 1, gap: 4 }}>
          <Title item={p.item} />
          <View style={{ ...row, gap: 5 }}>
            <If when={warning(p.item)}><View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#e45245" }} /></If>
            <Text style={{ color: c.muted, fontSize: 12, flex: 1, numberOfLines: 1 }}>{status(p.item)}</Text>
          </View>
        </View>
      </Button>
      <SettingSwitch id={"engine-toggle-" + p.item.id} label={t(`启用 ${p.item.name}`, `Enable ${p.item.name}`)}
        checked={p.item.enabled} disabled={busy() || diagnoses()[p.item.id]?.kind === "running"} change={value => { void toggle(p.item, value); }} />
    </View>;
  }
  function Detail(p: { item: LocalEngine }) {
    const result = () => diagnoses()[p.item.id]?.kind;
    return <View style={{ padding: 16, gap: 9, borderTopWidth: 1, borderColor: c.line }}>
      <View style={row}><AgentMark engine={p.item.kernel} size={18} /><View style={{ flex: 1 }}><Title item={p.item} detail /></View></View>
      <View style={row}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ fontSize: 12, color: c.muted }}>{metadata()[p.item.id]?.account && p.item.enabled && !result() ? t("账户", "Account") : t("连接状态", "Connection status")}</Text>
          <Note text={status(p.item, true)} error={warning(p.item)} />
        </View>
        <If when={p.item.enabled && p.item.detected}>
          <SettingButton id="engine-test" label={result() === "failed" ? t("重试", "Retry") : t("测试连接", "Test connection")}
            selected disabled={busy() || result() === "running"} onPress={() => { void diagnose(p.item); }} />
        </If>
      </View>
      <View style={{ ...row, justifyContent: "space-between" }}>
        <SettingButton label={t("启动配置", "Launch settings")} text={(expanded() ? "⌄  " : "›  ") + t("启动配置", "Launch settings")}
          onPress={() => expanded.set(!expanded())} />
        <If when={p.item.kernel === "custom"}><SettingButton label={t("编辑连接", "Edit connection")} disabled={busy()}
          onPress={() => page.set({ kind: "edit", engine: p.item })} /></If>
      </View>
      <If when={expanded()}>
        <Note text={p.item.path || p.item.command} />
        <If when={p.item.args.length > 0}><Note text={t(`启动参数  ${JSON.stringify(p.item.args)}`, `Arguments  ${JSON.stringify(p.item.args)}`)} /></If>
        <If when={p.item.model}><Note text={t(`默认模型  ${p.item.model}`, `Default model  ${p.item.model}`)} /></If>
      </If>
    </View>;
  }

  const list = () => page.set({ kind: "list" });
  const add = () => page.set({ kind: "add" });
  void scan();
  return <View style={{ flex: 1, gap: 8 }}>
    <If when={error()}><Note text={localizeError(error())} error /></If>
    <If when={page().kind === "list"}>
      <View style={row}>
        <Text style={{ color: c.text, fontWeight: "600", fontSize: 15 }}>{t("引擎", "Engines")}</Text>
        <SettingButton label={t("添加引擎", "Add engine")} text="＋" onPress={add} disabled={busy()} />
        <View style={{ flex: 1 }} />
        <SettingButton label={t("重新扫描", "Rescan")} disabled={busy()} text={scanning() ? t("扫描中…", "Scanning…") : t("重新扫描", "Rescan")} onPress={() => { void scan(); }} />
      </View>
      <Scroll ref={ref => { scroll = ref; }} testID="local-engine-list" style={{ flex: 1 }}>
        <View style={{ borderWidth: 1, borderColor: c.line, borderRadius: 12, overflow: "hidden" }}>
          <Each of={visible()} key={engine => engine.id}>{engine => <EngineRow item={engine()} />}</Each>
          <If when={!scanning() && !error() && !visible().length}><View style={{ padding: 15 }}><Note text={t("未发现已安装的引擎。", "No installed engines found.")} /></View></If>
          <Button testID="engine-add" disabled={busy()} onPress={add} style={{ padding: 14 }} hoverStyle={{ backgroundColor: c.sidebar }}>
            <Text style={{ color: c.muted, fontSize: 13 }}>{t("＋　添加引擎", "＋  Add engine")}</Text>
          </Button>
          <If when={selected()}>{engine => <Detail item={engine()} />}</If>
        </View>
      </Scroll>
      <Text style={{ fontSize: 12, color: c.muted }}>{t("所有 Agent 共享这些设置。停用不会中断正在运行的任务。", "Shared by all agents. Disabling an engine won't interrupt running tasks.")}</Text>
    </If>
    <If when={page().kind === "add"}>
      <View style={{ alignItems: "flex-start" }}><SettingButton label={t("返回引擎列表", "Back to engines")} text={t("‹ 本机引擎", "‹ Local engines")} onPress={list} /></View>
      <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10 }}>
        <View style={{ alignItems: "flex-start" }}><SettingButton label={t("添加自定义 ACP 引擎", "Add custom ACP engine")} selected onPress={() => page.set({ kind: "edit" })} /></View>
        <Each of={visible().filter(e => !e.enabled)} key={e => e.id}>{e =>
          <View style={row}><AgentMark engine={e().kernel} size={18} /><Text style={{ flex: 1, color: c.text }}>{e().name}</Text>
            <SettingButton label={t("启用", "Enable")} disabled={busy()} onPress={() => { void toggle(e(), true); list(); selectedId.set(e().id); }} /></View>}
        </Each>
        <Note text={t("安装以下程序后，返回列表重新扫描即可添加。", "Install a tool below, then rescan to add it.")} />
        <Each of={engines().filter(e => !e.detected && e.kernel !== "custom")} key={e => e.id}>{e =>
          <View style={{ ...row, paddingVertical: 7 }}><AgentMark engine={e().kernel} size={18} />
            <Text style={{ flex: 1, color: c.text, fontSize: 14 }}>{e().name}</Text><Note text={e().command} /></View>}
        </Each>
      </Scroll>
    </If>
    <If when={page().kind === "edit"}><EngineForm client={p.client} engine={edited()} cancel={() => edited() ? list() : add()}
      saved={id => { list(); void scan(id); }} /></If>
  </View>;
}
