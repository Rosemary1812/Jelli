import type { Jelli } from "jelli/native";

type Snapshot = Awaited<ReturnType<typeof Jelli.snapshot>>;
export type AvatarSnapshot = Pick<Snapshot, "mainStatus" | "error" | "messages" | "tasks" | "approvals">;
export type AvatarState = "idle" | "thinking" | "responding" | "sending" | "queued" | "waiting" | "failed" | "interrupted" | "working";
export const avatarLabels: Record<AvatarState, string> = {
  idle: "随时在这里", thinking: "正在思考", responding: "正在回复", sending: "正在发送",
  queued: "正在等待", waiting: "需要你确认", failed: "遇到了一点问题", interrupted: "已停止",
  working: "正在推进你的事项",
};

export function avatarState(snapshot: AvatarSnapshot | null, sending = false, disconnected = false): AvatarState {
  if (snapshot?.approvals.some(item => item.status === "pending")) return "waiting";
  if (disconnected || snapshot?.error || snapshot?.mainStatus === "error") return "failed";
  if (snapshot?.mainStatus === "stopping") return "interrupted";
  if (sending) return "sending";
  if (!snapshot || snapshot.mainStatus === "connecting") return "queued";
  if (snapshot.mainStatus === "running") {
    return snapshot.messages.some(m => m.role === "assistant" && m.status === "streaming" && m.text.trim()) ? "responding" : "thinking";
  }
  if (snapshot.messages.some(m => m.role === "user" && ["queued", "sending"].includes(m.status))) return "queued";
  if (snapshot.tasks.some(t => ["starting", "running", "approval", "stopping"].includes(t.status))) return "working";
  const last = snapshot.messages[snapshot.messages.length - 1];
  if (last?.status === "failed") return "failed";
  if (last && ["interrupted", "cancelled"].includes(last.status)) return "interrupted";
  return "idle";
}
