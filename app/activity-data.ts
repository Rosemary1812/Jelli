import type { Personal } from "personal/native";
import { dayLabel, timestamp } from "./sidebar-dates";

type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
type ActivitySource = {
  tasks: Pick<Snapshot["tasks"][number], "id" | "title" | "status">[];
  approvals: Pick<Snapshot["approvals"][number], "id" | "taskId" | "status" | "detail" | "method">[];
  messages: Pick<Snapshot["messages"][number], "relatedTaskId" | "at" | "status">[];
};

type Entry = {
  kind: "task" | "approval";
  id: string;
  title: string;
  status: string;
  time: number | undefined;
};
type Group = { heading: string; entries: Entry[] };

export function activityGroups(state: ActivitySource, now = new Date()): Group[] {
  // Both sides of an assignment retain dated messages carrying its task ID.
  const taskTimes = new Map<string, number>();
  let sendingTime: number | undefined;
  for (const message of state.messages) {
    const time = timestamp(message.at);
    if (time === undefined) continue;
    if (message.status === "sending") sendingTime = time;
    if (message.relatedTaskId && time > (taskTimes.get(message.relatedTaskId) ?? -Infinity)) {
      taskTimes.set(message.relatedTaskId, time);
    }
  }
  const pending = state.approvals.filter(a => a.status === "pending");
  const pendingTasks = new Set(pending.map(a => a.taskId));
  const knownTasks = new Set(state.tasks.map(t => t.id));
  const entries: Entry[] = state.tasks.slice().reverse().map(task => ({
    kind: "task", id: task.id, title: task.title,
    status: pendingTasks.has(task.id) ? "approval" : task.status,
    time: taskTimes.get(task.id),
  }));
  for (const approval of pending) {
    if (knownTasks.has(approval.taskId)) continue;
    entries.push({
      kind: "approval", id: approval.id, title: approval.detail.split("\n")[0] || approval.method,
      status: "approval", time: sendingTime,
    });
  }
  entries.sort((a, b) =>
    Number(b.status === "approval") - Number(a.status === "approval") ||
    (b.time ?? -Infinity) - (a.time ?? -Infinity));
  const groups = new Map<string, Group>();
  for (const entry of entries) {
    const day = dayLabel(entry.time, now);
    const heading = entry.status === "approval" ? `待确认 · ${day}` : day;
    const group = groups.get(heading);
    if (group) group.entries.push(entry);
    else groups.set(heading, { heading, entries: [entry] });
  }
  return [...groups.values()];
}
