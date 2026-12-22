import { t } from "./i18n";

export function sessionProblem(reason: string, settings?: { kernel: string; provider: string }) {
  if (reason.includes("请在设置中填写 OpenAI API Key"))
    return { kind: "apiKey", label: t("尚未设置 OpenAI API Key", "OpenAI API key required"),
      hint: t("请添加密钥，或切换到已登录的 Codex。", "Add a key or switch to your local Codex sign-in.") };
  if (/\binvalid_api_key\b|\b(?:incorrect|invalid) api key\b|\bapi key is invalid\b/i.test(reason))
    return { kind: "apiKey", label: t("API Key 无效", "Invalid API key"),
      hint: settings?.kernel === "pi" && settings.provider === "openai"
        ? t("请更新 OpenAI API Key，或切换到已登录的 Codex。", "Update your OpenAI API key or switch to your local Codex sign-in.")
        : t("请更新当前引擎的 API Key，或切换模型。", "Update your engine’s API key or switch models.") };
  if (/already has (?:an active|a live local) writer/i.test(reason))
    return { kind: "writer", label: t("会话被占用", "Session in use"),
      hint: t("请先在其他窗口关闭这个会话，再重新连接。", "Close this session in the other window, then reconnect.") };
  if (/网络连接已断开|network is unreachable|ENETUNREACH|ENETDOWN|ECONNREFUSED|connection refused|ECONNRESET|ENOTFOUND|网络连接失败/i.test(reason))
    return { kind: "network", label: t("网络连接失败", "Network connection failed"),
      hint: t("请检查网络连接及服务状态后重试。", "Check your network and service availability, then retry.") };
  if (/timed out|timeout|超时/i.test(reason))
    return { kind: "timeout", label: t("连接超时", "Connection timed out"),
      hint: t("服务未及时响应，请稍后重试。", "The service did not respond in time. Try again shortly.") };
  if (/找不到 .+程序 |请安装本地 Agent|executable not found/i.test(reason))
    return { kind: "missing", label: t("找不到本地引擎", "Engine not found"),
      hint: t("请在设置中检查引擎路径。", "Check the engine path in Settings.") };
  if (/请先.*登录|请先.*login|unauthorized|authentication required/i.test(reason))
    return { kind: "login", label: t("需要登录", "Sign-in required"),
      hint: t("请先登录当前引擎，再重新连接。", "Sign in to your engine, then reconnect.") };
  return { kind: "execution", label: t("执行失败", "Execution failed"),
    hint: t("悬停查看详情。请先核对执行进度，避免重复操作。", "Hover for details. Check progress before retrying.") };
}
