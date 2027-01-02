import type { DesktopState } from "./desktop-state";

export type PendingSend = { id: string; agent: string; replyTo: string };
type Chat = Pick<DesktopState, "selectedAgentId" | "mainStatus" | "messages" | "approvals">;
type Input = Pick<PendingSend, "id" | "replyTo">;

// Runtime replies carry the originating input ID. A queued follow-up may
// precede the earlier answer in the transcript. Steering shares a turn.
function belongsToInput(id: string, input: string) {
  if (id === "reply:" + input) return true;
  // A part or presentation has a unique token, then the full input ID.
  // Only split off that token: input IDs can themselves contain colons.
  const prefix = id.match(/^(?:reply:part|presentation):[^:]+:/);
  if (prefix) return id.slice(prefix[0].length) === input;
  return !id.startsWith("reply:");
}

function answerAfter(chat: Chat, index: number) {
  const input = chat.messages[index];
  const guided = input.status === "guided";
  for (let i = index + 1; i < chat.messages.length; i++) {
    const m = chat.messages[i];
    if (m.role !== "assistant" || m.status === "outdated" || m.exchangeFrom || m.exchangeTo || m.relatedTaskId ||
        m.replyTo !== input.replyTo || !(m.text.trim() || m.content?.length)) continue;
    if (!guided && !belongsToInput(m.id, input.id)) continue;
    return m;
  }
}

// Busy also includes background work. Only show a wait for a chat input.
export function waitingInput(chat: Chat, pending: PendingSend | null): Input | undefined {
  if (chat.mainStatus === "stopping" || chat.approvals.some(a => a.status === "pending")) return;
  const rows = chat.messages;
  if (pending?.agent === chat.selectedAgentId && !rows.some(m => m.id === pending.id)) return pending;
  if (chat.mainStatus === "error") return;
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i];
    if (m.role !== "user" || m.exchangeFrom || m.exchangeTo || m.relatedTaskId) continue;
    if (["queued", "sending", "guiding", "dispatching", "accepted", "deferred"].includes(m.status)
        || (m.status === "guided" && chat.mainStatus === "running")) return answerAfter(chat, i) ? undefined : m;
    return;
  }
}

export function firstReply(chat: Chat, input: Input) {
  const index = chat.messages.findIndex(m => m.id === input.id);
  if (index < 0 || chat.mainStatus === "error" || chat.mainStatus === "stopping") return;
  const answer = answerAfter(chat, index);
  if (answer && !["failed", "interrupted", "cancelled"].includes(answer.status)) return answer;
}

// The user bubble occupies at most 88% of the row inside its 20pt margins.
// Leave the swimmer (left 16, width 63) and a gap outside that footprint.
export function sharesWaitRow(input: Input, last: { id: string; content?: readonly unknown[] | null } | undefined, width: number) {
  return last?.id === input.id && !last.content?.length && 20 + (width - 40) * .12 >= 16 + 63 + 8;
}
