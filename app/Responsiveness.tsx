import { computed, signal, Text, View } from "nsh";
import type { JelliModule } from "jelli/native";
import { t } from "./i18n";
import { c, row } from "./palette";
import { Note, SettingButton, SettingSwitch } from "./SettingsControls";

type Entry = { at: number; pid: number; stage: string; detail: string; ms: number; rpc: number };
type Log = { enabled: boolean; missed: number; rows: Entry[] };
const phases: Record<string, [string, string]> = {
  availability: ["发送按钮状态", "Send availability"], replyAvailability: ["回复按钮状态", "Reply availability"],
  launch: ["客户端启动", "Client started"], monitor: ["鼠标监视", "Mouse monitor"],
  mouseDown: ["系统按下延迟", "Mouse down delay"], mouseUp: ["系统松开延迟", "Mouse up delay"],
  mainQueue: ["主队列调度", "Main queue"], windowUpdate: ["窗口更新", "Window update"],
  mainStall: ["主线程未响应", "Main thread stalled"], mainRecovered: ["主线程恢复", "Main thread resumed"],
  press: ["进入操作", "Handler entered"], return: ["操作返回", "Handler returned"], throw: ["操作抛错", "Handler threw"],
  frame: ["下一帧回调", "Next frame callback"], state: ["应用状态", "State applied"],
  blocked: ["操作被拦截", "Action blocked"], failed: ["操作失败", "Action failed"], stale: ["丢弃过期结果", "Stale result"],
  connect: ["开始连接", "Connecting"], connected: ["连接成功", "Connected"], sent: ["请求已发送", "Request sent"],
  received: ["收到响应", "Response received"], daemon: ["后台处理", "Daemon work"],
  done: ["请求完成", "RPC complete"], error: ["请求失败", "RPC failed"],
};
const warning = (e: Entry) => e.ms >= 250 || ["blocked", "throw", "failed", "error", "mainStall"].includes(e.stage)
  || (e.stage === "monitor" && e.detail !== "ready");
function time(at: number) {
  const d = new Date(at);
  return (d.getMonth()+1) + "/" + d.getDate() + " " + [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, "0")).join(":")
    + "." + String(d.getMilliseconds()).padStart(3, "0");
}

const log = signal<Log>({ enabled: false, missed: 0, rows: [] });
export function Responsiveness(p: { client: JelliModule }) {

  const busy = signal(false), failed = signal(false), issues = signal(false), limit = signal(50);
  const rows = computed(() => issues() ? log().rows.filter(warning) : log().rows);
  async function read(action: "enable" | "disable" | "read" | "clear") {
    if (busy()) return;
    busy.set(true);
    try {
      const next = JSON.parse(await p.client.interactionLog(action)) as Log;
      if (!Array.isArray(next.rows)) throw new Error();
      log.set(next);
      failed.set(false);
      limit.set(50);
    } catch { failed.set(true); }
    finally { busy.set(false); }
  }
  void read("read");
  return <View style={{ gap: 12 }}>
    <View style={{ ...row, flexWrap: "wrap" }}>
      <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t("本机响应记录", "Local response log")}</Text>
      <SettingSwitch id="response-switch" label={log().enabled ? t("停用并清空响应记录", "Disable and erase response log") : t("启用响应记录", "Enable response log")}
        checked={log().enabled} disabled={busy() || failed()} change={on => { void read(on ? "enable" : "disable"); }} />
      <View style={{ flex: 1 }} />
      <SettingButton label={t("只看异常和慢操作", "Slow or failed")} selected={issues()} onPress={() => issues.set(!issues())} />
      <SettingButton id="response-refresh" label={t("刷新记录", "Refresh log")} disabled={busy()} onPress={() => { void read("read"); }} />
      <SettingButton label={t("清空响应记录", "Erase log")} disabled={busy()} onPress={() => { void read("clear"); }} />
    </View>
    <Note text={t("独立于开发者模式，重启后保留。仅在本机保存操作类型、时间、进程和请求编号，最多 512 KB。关闭此开关会删除记录。", "Independent of developer mode. Up to 512 KB of action types, times, process and request numbers stay on this device across restarts. Switching off erases them.")} />
    <Note text={t("按时间倒序。请求耗时从发起时累计，后台处理单独计时。帧回调和窗口更新不能证明画面已显示。", "Newest first. RPC times are cumulative except daemon work. Frame callbacks and window updates do not confirm display.")} />
    <If when={failed()}><Note error text={t("无法读写本机记录，请检查目录权限和磁盘空间。", "Could not access the log. Check permissions and free space.")} /></If>
    <If when={log().missed > 0}><Note error text={t("未能写入的事件数", "Events not written") + " · " + log().missed} /></If>
    <If when={!busy() && !failed() && !rows().length}><Note text={t("没有符合条件的记录", "No matching entries")} /></If>
    <If when={rows().length > 0}>
      <View style={row}>
        <Text style={{ fontSize: 12, color: c.muted, width: 136 }}>{t("本机时间", "Local time")}</Text>
        <Text style={{ fontSize: 12, color: c.muted, flex: 1 }}>{t("阶段", "Stage")}</Text>
        <Text style={{ fontSize: 12, color: c.muted, flex: 1 }}>{t("操作或状态", "Action or state")}</Text>
        <Text style={{ fontSize: 12, color: c.muted, width: 99 }}>{t("进程 · 请求", "PID · RPC")}</Text>
        <Text style={{ fontSize: 12, color: c.muted, width: 66, textAlign: "right" }}>{t("耗时", "Elapsed")}</Text>
      </View>
    </If>
    <Each of={rows().slice(0, limit())}>{item => <View style={{ ...row, borderTopWidth: 1, borderColor: c.line, paddingTop: 8 }}>
      <Text style={{ fontSize: 12, color: c.muted, width: 136 }}>{time(item().at)}</Text>
      <Text style={{ fontSize: 13, color: warning(item()) ? "#c35643" : c.text, flex: 1 }}>{phases[item().stage] ? t(...phases[item().stage]) : item().stage}</Text>
      <Text style={{ fontSize: 12, color: c.muted, flex: 1 }}>{item().detail}</Text>
      <Text style={{ fontSize: 12, color: c.muted, width: 99 }}>{String(item().pid) + (item().rpc ? " · #" + item().rpc : "")}</Text>
      <Text style={{ fontSize: 12, color: c.text, width: 66, textAlign: "right" }}>{item().detail === "untimed" ? "—" : item().ms + " ms"}</Text>
    </View>}</Each>
    <If when={rows().length > limit()}><SettingButton label={t("查看更多记录", "Show more entries")} onPress={() => limit.set(limit() + 50)} /></If>
  </View>;
}
