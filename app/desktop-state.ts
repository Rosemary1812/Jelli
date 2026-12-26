import type { Jelli } from "jelli/native";

type Snapshot = Awaited<ReturnType<typeof Jelli.snapshot>>;
type Page = NonNullable<Awaited<ReturnType<typeof Jelli.desktopSnapshot>>>;
export type DesktopState = Snapshot & {
  history?: Pick<Page, "start" | "end" | "epoch" | "localCount" | "context">;
};

// The daemon's cursor counts persisted rows, including hidden events.
// localCount indexes the projected rows, excluding the remote exchange suffix.
export function mergePage(previous: DesktopState | undefined | null, page: Page): DesktopState {
  const { snapshot, mode, start, end, epoch, localCount } = page;
  const reuse = mode !== "replace" && previous?.selectedAgentId === snapshot.selectedAgentId;
  const kept = reuse ? previous?.history?.localCount ?? 0 : 0;
  let context = page.context;
  if (reuse && page.reuseContext) {
    context = previous?.history?.context ?? [];
    if (page.context.length) {
      // A full quoted root replaces its earlier file or task summary in place.
      const byId = new Map(context.map(m => [m.id, m]));
      for (const root of page.context) byId.set(root.id, root);
      context = [...byId.values()];
    }
  }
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

// Another window may remove the selected assistant. An ordinary connection
// failure must not switch the active conversation or replace its composer.
export async function recoverRemovedAgent(
  previous: DesktopState, error: unknown, readMain: () => Promise<DesktopState | null>,
) {
  if (!String(error).endsWith("Agent 不存在")) return null;
  const main = await readMain().catch(() => null);
  if (!main || main.selectedAgentId !== main.mainAgentId || main.rosterId !== previous.rosterId ||
      main.sequence < previous.sequence || main.agents.some(agent => agent.id === previous.selectedAgentId)) return null;
  return main;
}
