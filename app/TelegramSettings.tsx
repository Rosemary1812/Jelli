import type { Jelli } from "jelli/native";
import { cleanup, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "./i18n";
import { c, row } from "./palette";
import { Note, SettingButton } from "./SettingsControls";

type Topic = { agentId: string; sessionId: string; name: string; main: boolean; paused: boolean };
type Connection = {
  state: "off" | "pairing" | "paired" | "error"; bot: string; device: string;
  code: string; link: string; expires: number; error: string; topics: Topic[]; demo?: boolean;
};

// Native exceptions can include request details. Only display known, static messages.
const messages: Record<string, string> = {
  "Telegram Token 无效": "Invalid Telegram bot token.",
  "Telegram 令牌无效或已撤销": "This Telegram token is invalid or has been revoked.",
  "无法连接 Telegram，请检查网络和系统代理": "Could not reach Telegram. Check your network and system proxy.",
  "无法访问 Telegram 凭据，请检查系统凭据存储": "Could not access your system credential store.",
  "此机器人已配置 Webhook，请使用独立的机器人": "This bot has a webhook. Use a dedicated bot.",
  "此机器人已被其他连接占用，请检查其他设备或 Webhook": "Another connection is using this bot. Check other devices and webhooks.",
  "Telegram 未确认机器人设置，请稍后重试": "Telegram could not confirm the bot settings. Try again later.",
  "Telegram 话题或按钮设置未生效，请检查机器人设置后重试": "Check the bot’s topic and button settings, then try again.",
  "Telegram 话题已关闭或不存在": "This Telegram topic is closed or no longer exists.",
  "机器人无权访问此对话，请检查是否已屏蔽机器人": "The bot cannot access this chat. Check whether it is blocked.",
  "会话已更换，请刷新后确认": "The session has changed. Refresh and confirm it again.",
  "请先断开已有的 Telegram 连接": "Disconnect the current bot before connecting another.",
  "未找到 Telegram 凭据，请断开后重新连接": "Missing Telegram credential. Disconnect and reconnect.",
  "Telegram 凭据已更换，请重新配对": "The Telegram credential has changed. Pair again.",
  "无法启动 Telegram，请断开后重新连接": "Could not start Telegram. Disconnect and reconnect.",
  "Telegram 请求无效": "Telegram rejected the request.",
  "Telegram 服务暂时不可用": "Telegram is temporarily unavailable.",
  "Telegram 请求过于频繁，稍后重试": "Too many Telegram requests. Try again later.",
  "找不到 Telegram 资源，请检查令牌或文件": "Telegram resource not found. Check the token or file.",
  "Telegram 请求被重定向，已停止连接": "Telegram redirected the request. The connection was stopped.",
  "文件或消息超出 Telegram 大小限制": "The message or file exceeds Telegram’s size limit.",
};
export function connectionError(reason: unknown) {
  const detail = String(reason);
  const known = Object.keys(messages).find(key => detail.includes(key));
  return known ? t(known, messages[known]) : t("操作未完成，请刷新连接状态后重试。", "Refresh the connection and try again.");
}

export function TelegramSettings(p: { client: typeof Jelli }) {
  const status = signal<Connection | null>(null), token = signal(""), error = signal("");
  const busy = signal(false), revoke = signal(false), now = signal(Date.now());
  const available = typeof p.client.telegramStatus === "function";
  let active = true, reading = false, revision = 0;
  function show(value: string) {
    if (!active) return;
    const next: Connection = JSON.parse(value);
    status.set(next);
    now.set(Date.now());
    error.set("");
  }
  async function refresh() {
    if (busy() || reading || revoke()) return;
    const started = revision;
    reading = true;
    try {
      const json = await p.client.telegramStatus();
      if (started === revision) show(json);
    } catch {
      if (active && started === revision) error.set(t("暂时无法读取连接状态，请刷新。", "Could not load the connection. Try refreshing."));
    } finally { reading = false; }
  }
  async function update(request: () => Promise<string>) {
    if (busy()) return;
    revision++;
    busy.set(true);
    revoke.set(false);
    try { show(await request()); }
    catch (reason) {
      if (active) error.set(connectionError(reason));
    } finally { if (active) busy.set(false); }
  }
  function connect() {
    const value = token().trim();
    if (!value || busy()) return;
    token.set("");
    void update(() => p.client.telegramConnect(value));
  }
  const minutes = () => Math.max(0, Math.ceil(((status()?.expires ?? 0) * 1000 - now()) / 60000));
  const valid = () => Boolean(status()?.code && minutes());
  async function openChat() {
    const link = status()?.link;
    if (!link || (status()?.expires ?? 0) * 1000 <= Date.now() || !/^https:\/\/t\.me\/[a-zA-Z0-9_]+\?start=[a-zA-Z0-9_-]+$/.test(link)) return;
    try { if ((await openUrl(link)).opened) return; } catch { /* Show the manual alternative. */ }
    if (active) error.set(t("请在 Telegram 私聊中发送上方命令。", "Send the command above in a private Telegram chat."));
  }
  if (available) void refresh();
  const timer = setInterval(() => {
    if (status()?.state === "pairing") {
      now.set(Date.now());
      void refresh();
    }
  }, 3000);
  cleanup(() => { active = false; clearInterval(timer); });

  const card = () => ({ backgroundColor: c.card, borderColor: c.line, borderWidth: 1, borderRadius: 12, padding: 16, gap: 12 });
  const title = () => ({ color: c.text, fontSize: 15, fontWeight: "600" as const });
  return <Scroll testID="telegram-settings" style={{ flex: 1 }} contentStyle={{ gap: 14, paddingBottom: 12 }}>
    <If when={!available}><Note text={t("请在桌面客户端配置 Telegram。", "Set up Telegram in the desktop app.")} /></If>
    <If when={available}>
      <If when={!status() && !error()}><Note text={t("正在读取连接状态…", "Checking connection…")} /></If>
      <Note text={t("助手沿用电脑上的权限，配对账号可直接审批。消息、图片和审批详情会经过 Telegram 云端。", "Agents keep their desktop permissions. The paired account can handle the same approvals. Messages, images and approval details pass through Telegram’s cloud.")} />
      <If when={status()?.state === "off"}>
        <View style={card()}>
          <Text style={title()}>{t("在手机上接着聊", "Continue on your phone")}</Text>
          <Note text={status()?.demo
            ? t("示例数据 · 输入 demo 体验配对，请勿填写真实 Token。", "Sample data · Enter demo to try pairing. Do not enter a real token.")
            : t("在 Telegram 找到 @BotFather，发送 /newbot 创建专用机器人，粘贴它返回的 Token。", "Send /newbot to @BotFather in Telegram. Paste the token for your dedicated bot here.")} />
          <View style={{ ...row }}>
            <Input testID="telegram-token" masked autoCorrect={false} autoComplete="off" readonly={busy()} accessibilityLabel="Bot Token" placeholder="Bot Token"
              value={token()} onChange={e => token.set(e.value)} onSubmit={connect}
              style={{ flex: 1, height: 36, fontSize: 14, paddingHorizontal: 10, borderRadius: 8, color: c.text, backgroundColor: c.well }} />
            <Button testID="telegram-connect" disabled={busy() || !token().trim()} onPress={connect}
              style={{ backgroundColor: c.accent, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 8, opacity: busy() || !token().trim() ? 0.5 : 1 }}
              hoverStyle={{ backgroundColor: c.accentHover }}>
              <Text style={{ fontSize: 14, fontWeight: "600", color: c.onAccent }}>{busy() ? t("连接中…", "Connecting…") : t("连接", "Connect")}</Text>
            </Button>
          </View>
        </View>
      </If>
      <If when={status() && status()?.state !== "off"}>
        <View style={card()}>
          <View style={{ ...row }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={title()}>{status()?.bot ? "@" + status()?.bot.replace(/^@/, "") : "Telegram"}</Text>
              <Note text={status()?.device ?? ""} />
            </View>
            <Text testID="telegram-state" style={{ color: c.muted, fontSize: 13 }}>
              {status()?.state === "paired" ? t("已配对", "Paired") : status()?.state === "pairing" ? t("等待配对", "Awaiting pairing") : t("连接异常", "Connection error")}
            </Text>
            <SettingButton id="telegram-refresh" label={t("刷新", "Refresh")} disabled={busy()} onPress={() => { void refresh(); }} />
          </View>
          <If when={status()?.state === "pairing"}>
            <If when={valid()} else={<Note text={t("配对码已过期。", "The pairing code has expired.")} />}>
              <Note text={t("用本人账号点击「开始」，或私聊发送下方命令。请勿分享配对码。", "Tap Start with your own account or send the command privately. Keep the code secret.")} />
              <View selectable style={{ backgroundColor: c.well, padding: 10, borderRadius: 7 }}>
                <Text testID="telegram-code" style={{ fontSize: 14, color: c.text }}>{"/start " + status()?.code}</Text>
              </View>
            </If>
            <View style={{ ...row, flexWrap: "wrap" }}>
              <If when={valid() && status()?.link}>
                <SettingButton selected id="telegram-open" label={t("打开 Telegram ↗", "Open Telegram ↗")} onPress={() => { void openChat(); }} />
              </If>
              <SettingButton id="telegram-pair" label={t("重新生成配对码", "New pairing code")} disabled={busy()} onPress={() => { void update(() => p.client.telegramPair()); }} />
              <If when={valid()}><Note text={t(`约 ${minutes()} 分钟后失效`, `Expires in ~${minutes()} min`)} /></If>
            </View>
          </If>
          <If when={status()?.state === "paired"}>
            <Each of={status()?.topics ?? []}>{topic => <View style={{ ...row, paddingTop: 12, borderTopWidth: 1, borderColor: c.line }}>
              <Text style={{ flex: 1, color: c.text, fontSize: 14 }}>{topic().name}</Text>
              <If when={topic().paused} else={<Note text={topic().main ? t("默认话题", "Default topic") : t("独立话题", "Separate topic")} />}>
                <Note text={t("已暂停", "Paused")} />
                <SettingButton id={"telegram-resume-" + topic().agentId} label={t("连接当前会话", "Use current session")} disabled={busy()}
                  onPress={() => { const item = topic(); void update(() => p.client.telegramResume(item.agentId, item.sessionId)); }} />
              </If>
            </View>}</Each>
          </If>
        </View>
      </If>
      <If when={error() || status()?.error}>
        <View style={{ ...row }}>
          <View style={{ flex: 1 }}><Note error text={error() || connectionError(status()?.error)} /></View>
          <If when={!status() || status()?.state === "off"}>
            <SettingButton id="telegram-retry" label={t("刷新", "Refresh")} onPress={() => { void refresh(); }} />
          </If>
        </View>
      </If>
      <Note text={t("主助手使用默认话题，其他已连接助手各有一个话题。请保持电脑唤醒、联网，并运行水族馆后台。", "The main agent uses the default topic. Other connected agents get their own topics. Keep this computer awake and online with Jelli running in the background.")} />
      <If when={status() && status()?.state !== "off"}>
        <View style={{ ...row, flexWrap: "wrap" }}>
          <If when={revoke()} else={<SettingButton id="telegram-disconnect" label={t("断开连接", "Disconnect")} disabled={busy()} onPress={() => revoke.set(true)} />}>
            <Note text={t("解除配对并删除本机 Token？", "Unpair and delete the token on this computer?")} />
            <SettingButton id="telegram-cancel" label={t("取消", "Cancel")} onPress={() => revoke.set(false)} />
            <SettingButton selected id="telegram-confirm" label={t("确认断开", "Confirm disconnect")} onPress={() => { void update(() => p.client.telegramDisconnect()); }} />
          </If>
        </View>
      </If>
    </If>
  </Scroll>;
}
