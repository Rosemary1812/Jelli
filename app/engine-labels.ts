import { t } from "./i18n";
export const kernelLabels: Record<string, string> = {
  pi: "Pi", claude: "Claude Code", codex: "Codex", devin: "Devin", cursor: "Cursor", opencode: "OpenCode",
  gemini: "Gemini CLI", copilot: "GitHub Copilot", kimi: "Kimi CLI", qwen: "Qwen Code",
  dsh: "DeepSeek Harness", grok: "Grok", goose: "Goose", antigravity: "Antigravity",
  kiro: "Kiro", amp: "Amp", qoder: "Qoder", get custom() { return t("自定义 ACP", "Custom ACP"); },
};

export function piAuthLabel(kernel: string, provider: string) {
  if (kernel !== "pi") return "";
  if (provider === "openai") return "OpenAI API Key";
  if (provider === "openai-codex") return t("Codex 登录", "Codex sign-in");
  return "";
}
