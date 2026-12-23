import { t, localizeError } from "./i18n";
import { Canvas, Path2D, cleanup, computed, Scroll, signal, Text, View } from "nsh";
import { AgentMark } from "./AgentMark";
import { Button } from "nsh/base";
import type { Jelli } from "jelli/native";
import { c, row } from "./palette";
import { Note, SettingButton, SettingField, SettingSwitch } from "./SettingsControls";
import { ActionTip } from "./Shortcuts";
import { engineInstalls, InstallRing } from "./EngineInstall";
import { OpenAiSettings } from "./OpenAiSettings";

type LocalEngine = Awaited<ReturnType<typeof Jelli.localEngines>>[number];
type Diagnosis = { kind: "running" } | { kind: "success" } | { kind: "failed"; reason: string };
type Metadata = Awaited<ReturnType<typeof Jelli.engineMetadata>>;
type Page = { kind: "list" } | { kind: "edit"; engine?: LocalEngine };

function EngineForm(p: { client: typeof Jelli; engine?: LocalEngine; cancel: () => void; saved: (id: string) => void }) {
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

export function LocalEngines(p: { client: typeof Jelli; initialEngine?: string; close: () => void }) {
  const engines = signal<LocalEngine[]>([]), page = signal<Page>({ kind: "list" });
  const openId = signal(""), error = signal("");
  const scanning = signal(false), changing = signal(""), metadata = signal<Record<string, Metadata>>({});
  const diagnoses = signal<Record<string, Diagnosis>>({});
  const busy = () => scanning() || !!changing();
  const visible = computed(() => engines().filter(e => e.detected || e.kernel === "custom"));
  const edited = () => { const current = page(); return current.kind === "edit" ? current.engine : undefined; };
  let active = true, rescanPending = false;
  function flushScan() {
    if (!busy() && rescanPending) { rescanPending = false; void scan(); }
  }
  cleanup(() => { active = false; });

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
    if (busy()) { rescanPending = true; return; }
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
      if (focus || !next.some(engine => engine.id === openId())) openId.set(focus);
      for (const engine of next) void readMetadata(engine);
    } catch (e) { if (active) error.set(String(e)); }
    finally { if (active) { scanning.set(false); flushScan(); } }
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
      if (enabled) void readMetadata(updated);
    } catch (e) { if (active) error.set(String(e)); }
    finally { if (active) { changing.set(""); flushScan(); } }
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
  const client = p.client, adding = signal(true);
  const installs = engineInstalls(client, () => { void scan(); }, error.set);
  const available = computed(() => engines().filter(e => !e.detected && e.kernel !== "custom"));

  // Only the initial visit from the “API key settings” recovery action opens the form.
  let revealKeyOnMount = p.initialEngine === "pi";
  function PiKeySettings() {
    const initiallyExpanded = revealKeyOnMount;
    revealKeyOnMount = false;
    return <OpenAiSettings client={client} initiallyExpanded={initiallyExpanded} />;
  }
  function EngineRow(p: { item: LocalEngine; available?: boolean }) {
    const id = () => p.item.id;
    const chosen = () => openId() === id();
    const expand = () => openId.set(chosen() ? "" : id());
    const installing = () => installs.busy(id());
    const failed = () => installs.failure(id());
    const command = () => installs.commands()[id()];
    const connected = () => p.item.enabled && !warning(p.item) &&
      (diagnoses()[id()]?.kind === "success" || metadata()[id()]?.auth === "authenticated");
    const connect = () => !p.available && p.item.enabled && p.item.detected && !connected();
    const action = () => installing() ? t("取消安装", "Cancel installation") :
      failed() ? t("重试", "Retry") : t("安装", "Install");
    return <View testID={"engine-" + id()}>
      <View hoverStyle={{ backgroundColor: c.sidebar }} style={{ ...row, borderRadius: 9, paddingRight: 6 }}>
        <Button testID={"engine-row-" + id()} accessibilityLabel={t(`查看 ${p.item.name}`, `View ${p.item.name}`)}
          selected={chosen()} onPress={expand} style={{ ...row, flex: 1, height: 65, paddingLeft: 6, gap: 12 }}>
          <AgentMark engine={p.item.kernel} size={22} />
          <Text style={{ color: c.text, fontSize: 14, fontWeight: "600", flexShrink: 1, numberOfLines: 1 }}>{p.item.name}</Text>
          <If when={!p.available}>
            <If when={connected()}><View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#33a873" }} /></If>
            <Text style={{ flex: 1, color: c.muted, fontSize: 12, numberOfLines: 1 }}>{status(p.item)}</Text>
          </If>
          <If when={p.available}><View style={{ flex: 1 }} /></If>
          <If when={p.available ? !command() : !connect()}>
            <Text style={{ color: c.muted, fontSize: 17, paddingRight: 6 }}>{chosen() ? "⌄" : "›"}</Text>
          </If>
        </Button>
        <If when={connect()}>
          <Button testID={"engine-connect-" + id()} accessibilityLabel={t(`连接 ${p.item.name}`, `Connect ${p.item.name}`)}
            disabled={busy() || diagnoses()[id()]?.kind === "running"} onPress={() => { openId.set(id()); void diagnose(p.item); }}
            style={{ backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 18, paddingVertical: 7 }}
            hoverStyle={{ backgroundColor: c.accentHover }}>
            <Text style={{ color: c.onAccent, fontSize: 13, fontWeight: "500" }}>{t("连接", "Connect")}</Text>
          </Button>
        </If>
        <If when={p.available && command()}>
          <Button testID={"engine-install-" + id()} accessibilityLabel={action() + " " + p.item.name}
            tooltip={<ActionTip label={installing() ? t("取消安装", "Cancel installation") : command()} />}
            disabled={installs.sending()} onPress={() => { void installs.press(id()); }}
            style={{ borderWidth: 1, borderColor: c.line, borderRadius: 8, minWidth: 62, height: 30, paddingHorizontal: 12,
              alignItems: "center", justifyContent: "center", backgroundColor: c.card }}
            hoverStyle={{ backgroundColor: c.bubble }}>
            <If when={installing()} else={<Text style={{ color: c.text, fontSize: 13, fontWeight: "500" }}>{action()}</Text>}>
              <View testID={"installing-" + id()}><InstallRing /></View>
            </If>
          </Button>
        </If>
      </View>
      <If when={p.available && (chosen() || failed())}>
        <View style={{ paddingLeft: 40, gap: 7, paddingBottom: 12 }}>
          <If when={failed()}><Note error text={failed()} /></If>
          <If when={command()} else={<Note text={p.item.kernel === "amp"
            ? t("先安装并登录 Amp，再手动安装第三方适配器 npm install -g amp-acp，完成后重新扫描。", "Install and sign in to Amp, then install the third-party adapter with npm install -g amp-acp and rescan.")
            : t(`安装 ${p.item.command} 后重新扫描。`, `Install ${p.item.command} and rescan.`)} />}>
            <Note text={command()} />
          </If>
          <If when={chosen() && p.item.kernel === "pi"}><PiKeySettings /></If>
        </View>
      </If>
      <If when={!p.available && chosen()}><Detail item={p.item} /></If>
      <View style={{ marginLeft: 40, height: 1, backgroundColor: c.line }} />
    </View>;
  }
  function Detail(p: { item: LocalEngine }) {
    const result = () => diagnoses()[p.item.id]?.kind;
    const expanded = signal(false);
    return <View style={{ paddingLeft: 45, paddingRight: 14, paddingBottom: 12, gap: 9 }}>
      <View style={row}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ fontSize: 12, color: c.muted }}>{metadata()[p.item.id]?.account && p.item.enabled && !result() ? t("账户", "Account") : t("连接状态", "Connection status")}</Text>
          <Note text={status(p.item, true)} error={warning(p.item)} />
        </View>
        <SettingSwitch id={"engine-toggle-" + p.item.id} label={t(`启用 ${p.item.name}`, `Enable ${p.item.name}`)}
          checked={p.item.enabled} disabled={busy() || result() === "running"} change={value => { void toggle(p.item, value); }} />
        <If when={p.item.enabled && p.item.detected}>
          <SettingButton id="engine-test" label={result() === "failed" ? t("重试", "Retry") : t("测试连接", "Test connection")}
            selected disabled={busy() || result() === "running"} onPress={() => { void diagnose(p.item); }} />
        </If>
      </View>
      <If when={p.item.kernel === "codex"}><Note text={t("默认使用本机 Codex 登录。", "Uses your local Codex sign-in by default.")} /></If>
      <If when={p.item.kernel === "pi"}><PiKeySettings /></If>
      <View style={{ ...row, justifyContent: "space-between" }}>
        <SettingButton label={t("启动配置", "Launch settings")} text={(expanded() ? "⌄  " : "›  ") + t("启动配置", "Launch settings")}
          onPress={() => expanded.set(!expanded())} />
        <If when={p.item.kernel === "custom"}><SettingButton label={t("编辑连接", "Edit connection")} disabled={busy()}
          onPress={() => page.set({ kind: "edit", engine: p.item })} /></If>
      </View>
      <If when={expanded()}>
        <If when={metadata()[p.item.id]?.version}><Note text={metadata()[p.item.id].version} /></If>
        <Note text={p.item.path || p.item.command} />
        <If when={p.item.args.length > 0}><Note text={t(`启动参数  ${JSON.stringify(p.item.args)}`, `Arguments  ${JSON.stringify(p.item.args)}`)} /></If>
        <If when={p.item.model}><Note text={t(`默认模型  ${p.item.model}`, `Default model  ${p.item.model}`)} /></If>
      </If>
    </View>;
  }

  const refreshIcon = new Path2D("M14 7A6 6 0 0 0 3 5 M14 3V7H10 M2 9A6 6 0 0 0 13 11 M2 13V9H6");
  const list = () => page.set({ kind: "list" });
  function refresh() { void scan(); void installs.refresh(true); }
  void scan(p.initialEngine ?? "");
  void installs.refresh(true);
  return <View style={{ flex: 1, gap: 8 }}>
    <View style={{ ...row, height: 54 }}>
      <Text style={{ flex: 1, color: c.text, fontSize: 22, fontWeight: "600" }}>{t("本机引擎", "Local engines")}</Text>
      <If when={page().kind === "list"}>
        <Button accessibilityLabel={t("重新扫描", "Rescan")} disabled={busy()} onPress={refresh}
          tooltip={<ActionTip label={t("重新扫描", "Rescan")} />} hoverStyle={{ backgroundColor: c.bubble }}
          style={{ padding: 7, borderRadius: 7, opacity: busy() ? 0.5 : 1 }}>
          <Canvas style={{ width: 16, height: 16 }} draw={ctx => {
            ctx.strokeStyle = c.muted; ctx.lineWidth = 1.4; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke(refreshIcon);
          }} />
        </Button>
      </If>
      <SettingButton label={t("关闭应用设置", "Close settings")} text="×" closesPanel onPress={p.close} />
    </View>
    <If when={error()}><Note text={localizeError(error())} error /></If>
    <If when={page().kind === "list"}>
      <Scroll testID="local-engine-list" style={{ flex: 1 }}>
        <Text style={{ fontSize: 13, color: c.muted, fontWeight: "600", paddingVertical: 12 }}>{t("已安装", "Installed")}</Text>
        <Each of={visible()} key={engine => engine.id}>{engine => <EngineRow item={engine()} />}</Each>
        <If when={!scanning() && !error() && !visible().length}><Note text={t("未发现已安装的引擎。", "No installed engines found.")} /></If>
        <Button testID="engine-add" accessibilityLabel={t("添加引擎", "Add engine")} onPress={() => adding.set(!adding())}
          style={{ ...row, marginTop: 14, height: 40, alignSelf: "flex-start" }}>
          <Text style={{ fontSize: 13, color: c.muted, fontWeight: "600" }}>{t("添加引擎", "Add engine")}</Text>
          <Text style={{ fontSize: 14, color: c.muted }}>{adding() ? "⌄" : "›"}</Text>
        </Button>
        <If when={adding()}>
          <Each of={available()} key={engine => engine.id}>{engine => <EngineRow available item={engine()} />}</Each>
        </If>
      </Scroll>
      <Button testID="engine-custom" accessibilityLabel={t("添加自定义 ACP 引擎", "Add custom ACP engine")} disabled={busy()}
        onPress={() => page.set({ kind: "edit" })} style={{ paddingVertical: 10, alignSelf: "flex-start", borderRadius: 7 }}
        hoverStyle={{ backgroundColor: c.sidebar }}>
        <Text style={{ color: c.muted, fontSize: 13 }}>{t("＋  自定义引擎", "＋  Custom engine")}</Text>
      </Button>
    </If>
    <If when={page().kind === "edit"}><EngineForm client={p.client} engine={edited()} cancel={list}
      saved={id => { list(); void scan(id); }} /></If>
  </View>;
}
