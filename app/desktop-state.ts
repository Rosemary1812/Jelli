import type { Personal } from "personal/native";

type Snapshot = Awaited<ReturnType<typeof Personal.snapshot>>;
type Page = NonNullable<Awaited<ReturnType<typeof Personal.desktopSnapshot>>>;
export type DesktopState = Snapshot & {
  history?: Pick<Page, "start" | "end" | "epoch" | "localCount" | "context">;
};

// The daemon's cursor counts persisted rows, including hidden events.
// localCount indexes the projected rows, excluding the remote exchange suffix.
export function mergePage(previous: DesktopState | undefined | null, page: Page): DesktopState {
  const { snapshot, mode, start, end, epoch, localCount } = page;
  const reuse = mode !== "replace" && previous?.selectedAgentId === snapshot.selectedAgentId;
  const kept = reuse ? previous?.history?.localCount ?? 0 : 0;
  const context = reuse && page.reuseContext ? previous?.history?.context ?? [] : page.context;
  const incoming = snapshot.messages;
  let messages = incoming;
  if (reuse && previous) {
    if (page.reuseExchanges && !localCount) {
      messages = previous.messages;
    } else if (page.reuseExchanges && mode === "prepend") {
      messages = [...incoming, ...previous.messages];
    } else {
      const local = previous.messages.length === kept ? previous.messages : previous.messages.slice(0, kept);
      if (mode === "prepend") {
        messages = [...incoming.slice(0, localCount), ...local, ...incoming.slice(localCount)];
      } else if (page.reuseExchanges && kept < previous.messages.length) {
        messages = [...local, ...incoming, ...previous.messages.slice(kept)];
      } else {
        messages = incoming.length ? [...local, ...incoming] : local;
      }
    }
  }
  return { ...snapshot, messages, history: { start, end, epoch, localCount: kept + localCount, context } };
}

export function withContext(state: DesktopState | null) {
  if (!state?.history?.context.length) return state;
  return { ...state, messages: [...state.history.context, ...state.messages] };
}
