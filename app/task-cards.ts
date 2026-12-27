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

// A review can quote the exact reply already present in both result and history.
export function taskRecordSummary(
  task: Pick<Snapshot["tasks"][number], "result" | "error" | "review">,
  messages: Pick<Snapshot["messages"][number], "role" | "text">[],
) {
  const result = task.result || task.error;
  const inHistory = messages.some(m => m.role === "assistant" && m.text === result);
  const review = result && task.review.endsWith("\n" + result)
    ? task.review.slice(0, -result.length).trimEnd() : task.review;
  const summary = task.result || localizeError(task.error);
  return [inHistory ? "" : summary, review === result ? "" : review].filter(Boolean).join("\n\n");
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
  const byTask = new Map<string, Card>();
  for (const task of state.tasks) {
    const anchor = anchors.get(task.id);
    if (!anchor) continue;
    const card: Card = { task, approvals: [], files: [] };
    byTask.set(task.id, card);
    byMessage.set(anchor, card);
  }
  for (const item of state.attention) {
    if (item.kind === "approval") byTask.get(item.taskId)?.approvals.push(item);
  }
  function collect(message: Message, owner: string) {
    const card = byTask.get(message.relatedTaskId);
    if (!card || message.exchangeFrom || message.role === "user") return;
    for (const group of message.content ?? []) {
      if (group.kind !== "files" || group.version !== 1 || (group.agentId && group.agentId !== owner)) continue;
      for (const file of readFileGroup(group.data).files) {
        if (!card.files.some(f => f.path === file.path)) card.files.push(file);
      }
    }
  }
  for (const message of state.messages) collect(message, state.selectedAgentId);
  for (const delivery of state.receivedFiles ?? []) collect(delivery, delivery.relatedAgentId ?? "");
  for (const card of byTask.values()) {
    card.files.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  }
  return byMessage;
}
