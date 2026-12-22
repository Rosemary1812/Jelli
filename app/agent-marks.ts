import codex from "./assets/agents/codex-color.svg";
import claude from "./assets/agents/claudecode-color.svg";
import pi from "./assets/agents/pi.svg";
import devin from "./assets/agents/devin-color.svg";
import cursor from "./assets/agents/cursor.svg";
import opencode from "./assets/agents/opencode.svg";
import gemini from "./assets/agents/geminicli-color.svg";
import copilot from "./assets/agents/githubcopilot.svg";
import kimi from "./assets/agents/kimi-color.svg";
import kimiDark from "./assets/agents/kimi-dark.svg";
import qwen from "./assets/agents/qwen-color.svg";
import dsh from "./assets/agents/deepseek-color.svg";
import grok from "./assets/agents/grok.svg";
import goose from "./assets/agents/goose.svg";
import antigravity from "./assets/agents/antigravity-color.svg";
import kiro from "./assets/agents/kiro-color.svg";
import amp from "./assets/agents/amp-color.svg";
import qoder from "./assets/agents/qoder-color.svg";
import qoderDark from "./assets/agents/qoder-dark.svg";

// Kimi and Qoder combine a monochrome foreground with a fixed brand accent.
const logos: Record<string, typeof codex> = {
  codex, claude, pi, devin, cursor, opencode, gemini, copilot, kimi, qwen, dsh, grok, goose, antigravity, kiro, amp, qoder,
};

export function agentMark(engine: string, dark: boolean) {
  if (dark && engine === "kimi") return kimiDark;
  if (dark && engine === "qoder") return qoderDark;
  return Object.prototype.hasOwnProperty.call(logos, engine) ? logos[engine] : undefined;
}

export const monochrome = new Set(["pi", "cursor", "opencode", "copilot", "grok", "goose"]);
