import type { Jelli } from "jelli/native";
import { localizeError } from "./i18n";
import { readFileGroup, type MediaFile } from "./media-data";

type Snapshot = Awaited<ReturnType<typeof Jelli.snapshot>>;
type Task = Pick<Snapshot["tasks"][number], "id" | "title" | "assigneeId" | "revision" | "status">;
type Message = Pick<Snapshot["messages"][number], "id" | "role" | "relatedTaskId">
  & Partial<Pick<Snapshot["messages"][number], "relatedAgentId" | "exchangeFrom">>
  & { content?: Pick<Snapshot["messages"][number]["content"][number], "kind" | "version" | "agentId" | "data">[] };
type Source = Pick<Snapshot, "selectedAgentId" | "attention">
  & { messages: Message[]; tasks: Task[]; receivedFiles?: Message[] };
type Card = {
  task: Task;
  approvals: Snapshot["attention"];
  files: MediaFile[];
};

type TaskResult = Pick<Snapshot["tasks"][number], "result" | "error" | "review">;

// Older records only have concatenated text. Keep two paragraphs together:
// a closing acknowledgement often follows the actual outcome.
export function taskExcerpt(result: string) {
  // Keep short replies intact even if the cause precedes a pair of closing notes.
  if (result.length <= 140) return result;
  const lines = result.trim().split(/\n+/);
  if (lines.length < 3 || /^ {0,3}(?:```|~~~)/m.test(result)) return result;
  const tail = lines.slice(-2).join("\n\n");
  return /^ {0,3}(?:[-*+] |\d+[.)] |\||>)/m.test(tail) ? result : tail;
}

export function taskRecordSummary(
  task: TaskResult,
  messages: Pick<Snapshot["messages"][number], "role" | "text">[],
) {
  const { result, error, review } = task;
  const quoted = result || error;
  const assessment = quoted && review.endsWith("\n" + quoted)
    ? review.slice(0, -quoted.length).trimEnd() : review;
  const replies = messages.filter(m => m.role === "assistant" && m.text);
  const last = replies[replies.length - 1]?.text;
  // Never promote a reply from a previous revision when the current one is empty.
  const excerpt = last && last.includes("\n") && result.endsWith("\n" + last)
    ? last : taskExcerpt(result);
  return {
    outcome: [error && error !== result ? localizeError(error) : "", excerpt].filter(Boolean).join("\n\n"),
    review: assessment === quoted ? "" : assessment,
    fullText: excerpt !== result ? result : "",
  };
}

// A delivery has the same immutable message ID in the requester's library
// and in the assignee's chat. A task may deliver several files in one turn.
export function taskDeliveryIds(state: Pick<Source, "messages" | "receivedFiles">, taskId: string) {
  const ids = new Set<string>();
  for (const rows of [state.messages, state.receivedFiles ?? []]) {
    for (const m of rows) {
      if (m.relatedTaskId !== taskId || m.exchangeFrom || m.role === "user") continue;
      if (m.content?.some(group => group.kind === "files" || group.kind === "pull_request")) ids.add(m.id);
    }
  }
  return [...ids];
}

export function taskCards(state: Source | null) {
  const byMessage = new Map<string, Card>();
  if (!state) return byMessage;
  const anchors = new Map<string, string>();
  for (const message of state.messages) {
    if (message.exchangeFrom || !message.relatedTaskId || message.role === "user" || anchors.has(message.relatedTaskId)) continue;
    anchors.set(message.relatedTaskId, message.id);
  }
  const byTask = new Map<string, { card: Card; paths: Set<string> }>();
  for (const task of state.tasks) {
    const anchor = anchors.get(task.id);
    if (!anchor) continue;
    const card: Card = { task, approvals: [], files: [] };
    byTask.set(task.id, { card, paths: new Set() });
    byMessage.set(anchor, card);
  }
  for (const item of state.attention) {
    if (item.kind === "approval") byTask.get(item.taskId)?.card.approvals.push(item);
  }
  // Message content already renders inline. Only add deliveries missing from that chat.
  function collect(message: Message, owner: string, inChat: boolean) {
    const entry = byTask.get(message.relatedTaskId);
    if (!entry || message.exchangeFrom || message.role === "user") return;
    const { card, paths } = entry;
    for (const group of message.content ?? []) {
      if (group.kind !== "files" || group.version !== 1 || (group.agentId && group.agentId !== owner)) continue;
      for (const file of readFileGroup(group.data).files) {
        if (paths.has(file.path)) continue;
        paths.add(file.path);
        if (!inChat) card.files.push(file);
      }
    }
  }
  for (const message of state.messages) collect(message, state.selectedAgentId, true);
  for (const delivery of state.receivedFiles ?? []) collect(delivery, delivery.relatedAgentId ?? "", false);
  for (const { card } of byTask.values()) {
    card.files.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  }
  return byMessage;
}
