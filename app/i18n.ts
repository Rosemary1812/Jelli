import { localeSettings, signal } from "nsh";

export type Language = "system" | "zh-CN" | "en";
export const language = signal<Language>("system");

export function systemLanguage(languages: readonly string[]) {
  for (const tag of languages) {
    const base = tag.split(/[-_]/)[0].toLowerCase();
    if (base === "en") return "en";
    if (base === "zh") return "zh-CN";
  }
  return "zh-CN";
}

// Only UI strings pass through here. Chat and user-supplied names stay verbatim.
export function t(zh: string, en?: string) {
  const choice = language();
  const current = choice === "system" ? systemLanguage(localeSettings().languages) : choice;
  return current === "en" && en ? en : zh;
}

// Preserve unknown diagnostics from the daemon and third-party engines.
const errors: Record<string, string> = {
  "无法访问 OpenAI API 密钥文件": "Could not access the OpenAI API key file.",
  "OpenAI API 未使用指定的提供商，请检查引擎设置": "OpenAI API did not use the selected provider. Check your engine settings.",
  "Pi 默认使用 OpenAI API，请切换到 OpenAI API 或选择其他 Pi 模型": "Pi defaults to the OpenAI API. Switch to OpenAI API or choose another Pi model.",
  "这项待办已处理": "This request has already been handled.",
  "找不到这位助手": "Assistant not found",
  "无法打开 GitHub，请检查默认浏览器": "Could not open GitHub. Check your default browser.",
  "一次最多添加 10 个文件": "Attach up to 10 files at a time.",
  "请选择不超过 20 MB 的普通文件": "Choose a regular file up to 20 MB.",
  "请选择有效的 PNG、JPEG 或 WebP 图片": "Choose a valid PNG, JPEG, or WebP image.",
  "头像图片过大，请缩小后重试": "Resize the image and try again.",
  "头像已失效，请重新选择图片": "Select the avatar image again.",
  "头像文件不可用，请重新选择图片": "This avatar is unavailable. Choose another image.",
  "执行已停止": "Execution stopped",
  "事项已取消": "Task cancelled",
  "执行已停止，已继续": "Execution stopped; continued",
  "无效的头像编号": "Invalid avatar ID.",
  "请在图片内裁剪头像": "Keep the crop inside the image.",
  "请粘贴不超过 20 MB 的非空图片": "Paste a nonempty image up to 20 MB.",
  "展示记录损坏": "This preview is damaged.",
  "音频无法播放，请尝试打开文件": "Cannot play audio. Try opening the file.",
  "图片无法读取，可打开文件检查": "Cannot read image. Try opening the file.",
  "视频无法播放，请尝试打开文件": "Cannot play video. Try opening the file.",
  "页面加载超时，请收起后重试；聊天摘要仍可使用。": "Page timed out. Collapse and reopen it to retry. The chat summary is still available.",
  "模拟会话不支持此操作。": "This action is unavailable in a simulation.",
  "Agent 不存在": "Agent not found",
  "Agent 名称不能为空": "Enter an agent name",
  "Agent 未连接": "Agent is offline",
  "事项不存在": "Task not found",
  "事项不存在或无权查看": "This task is unavailable or you don’t have permission to view it.",
  "找不到可继续的事项": "This task is unavailable for follow-up.",
  "请先核查该事项的执行结果": "Review this task’s result before continuing.",
  "会话不存在或已切换": "This session is no longer active",
  "内核连接中断，请检查启动参数和登录状态": "Connection lost. Check the launch options and sign-in status.",
  "内核未确认所选权限，本轮未发送": "The engine did not confirm permissions. Message not sent.",
  "后台尚未就绪，请稍后重试启动。": "The service is still starting. Try again shortly.",
  "找不到 jelli-daemon.exe，请完整解压 Jelli 或使用 python scripts/windows.py run 启动开发版。": "Missing jelli-daemon.exe. Extract the full Jelli archive or run python scripts/windows.py run.",
  "找不到本地后台，请使用 scripts/dev run 启动开发版。": "Local service missing. Use scripts/dev run to start the development build.",
  "Pi 未就绪，请检查本地模型配置": "Pi is not ready. Check your local model settings.",
  "不支持的内核": "Unsupported engine",
  "引擎已停用，请在「设置 → 本机引擎」中重新启用，或为此 Agent 切换引擎": "Engine disabled. Enable it under Settings → Local engines or switch this agent to another engine.",
  "本机引擎不存在": "Local engine not found",
  "原定时间已过，请先修改时间再启用": "Choose a future time before enabling this schedule.",
  "仅支持不超过 100 MB 的普通本地文件": "Choose a local file up to 100 MB.",
  "参数错误": "Invalid parameters",
};

export function localizeError(raw: string) {
  const message = raw.replace(/^Error: /, "");
  if (message === "请在设置中填写 OpenAI API Key") return t("尚未设置 OpenAI API Key", "No OpenAI API key is configured.");
  if (message === "invalid_api_key") return t("API Key 无效", "Invalid API key");
  if (message.startsWith("页面不可用：")) return t(raw, "Page unavailable: " + message.slice(6));
  if (message.startsWith("页面脚本错误：")) return t(raw, "Page script error: " + message.slice(7));
  return Object.prototype.hasOwnProperty.call(errors, message) ? t(raw, errors[message]) : raw;
}
