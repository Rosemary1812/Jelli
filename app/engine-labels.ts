import type { Jelli } from "jelli/native";
import { t } from "./i18n";
export const kernelLabels: Record<string, string> = {
  pi: "Pi", claude: "Claude Code", codex: "Codex", devin: "Devin", cursor: "Cursor", opencode: "OpenCode",
  gemini: "Gemini CLI", copilot: "GitHub Copilot", kimi: "Kimi CLI", qwen: "Qwen Code",
  dsh: "DeepSeek Harness", grok: "Grok", goose: "Goose", antigravity: "Antigravity",
  kiro: "Kiro", amp: "Amp", qoder: "Qoder", get custom() { return t("自定义 ACP", "Custom ACP"); },
};

export function usesOpenAi(settings: { kernel: string; provider: string }) {
  return settings.kernel === "pi" && settings.provider === "openai";
}
export async function engineChoices(client: Pick<typeof Jelli, "localEngines" | "hasOpenAiKey">, current?: { kernel: string; provider: string }) {
  const [list, hasKey] = await Promise.all([client.localEngines(), client.hasOpenAiKey().catch(() => false)]);
  return { list, showPiAuth: hasKey || !!(current && usesOpenAi(current)) };
}
