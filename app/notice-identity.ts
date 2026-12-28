import type { DesktopState } from "./desktop-state";

type RecoveryState = Pick<DesktopState, "piSession" | "mainStatus" | "error"> & {
  settings: Pick<DesktopState["settings"], "kernel">;
  messages: Pick<DesktopState["messages"][number], "id" | "role" | "statusDetail" | "exchangeFrom">[];
};

export function sessionRecoveryKey(agent: string, state: RecoveryState | null): string {
  // A task can append a link while the same main conversation is reconnecting.
  const input = state?.mainStatus === "error" && state.error
    ? state.messages.findLast(m => m.role === "user" && !m.exchangeFrom && m.statusDetail === state.error)
    : undefined;
  return JSON.stringify([agent, state?.piSession, state?.settings.kernel, state?.error, state?.mainStatus, input?.id]);
}

function writerThread(error: string): string | undefined {
  return /\bthread\s+(\S+)\s+already has (?:an active|a live local) writer\b/i.exec(error)?.[1];
}

export function sameNotice(first: string, second: string): boolean {
  if (!first || !second) return false;
  if (first === second) return true;
  const thread = writerThread(first);
  return !!thread && thread === writerThread(second);
}

export function reconnectId(scope: "backend" | "session" | "stopping", backendOffline: boolean): string {
  if (scope === "backend" || !backendOffline) return "reconnect";
  return `${scope}-reconnect`;
}
