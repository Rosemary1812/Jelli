import { computed, effect, signal } from "nsh";

type Summary = { id: string; lastIncomingId: string };
export type ReadState = Record<string, string>;

export function restoreReadState(value: string | null | undefined): ReadState {
  try {
    const data = JSON.parse(value || "{}");
    if (data && typeof data === "object" && !Array.isArray(data) &&
        Object.values(data).every(id => typeof id === "string")) return data;
  } catch { /* A missing or invalid local baseline starts from today's roster. */ }
  return {};
}

// Existing conversations start read on upgrade. An empty ID is a valid
// baseline: the first reply in an empty conversation should light the dot.
export function updateReadState(previous: ReadState, agents: Summary[], visible: string): ReadState {
  let next = previous;
  for (const agent of agents) {
    const incoming = agent.lastIncomingId || "";
    if (previous[agent.id] === manualUnread) continue;
    if (Object.hasOwn(previous, agent.id) && (previous[agent.id] === incoming || (agent.id !== visible && incoming))) continue;
    if (next === previous) next = { ...previous };
    next[agent.id] = incoming;
  }
  return next;
}

// Only explicit edits and restoring a workspace replace the baseline.
// Focus and incoming messages advance it without writing back into an effect.
export function createReadTracker(
  current: () => { agents: Summary[]; visible: string } | undefined,
  persist: (value: ReadState) => void,
) {
  type Source = { value: ReadState | null; manual: boolean };
  const source = signal<Source>({ value: null, manual: false });
  const snapshot = computed<{ source: Source; value: ReadState | null }>(last => {
    const input = source();
    const previous = last?.source === input ? last.value : input.value;
    const view = previous && current();
    const value = view && previous ? updateReadState(previous, view.agents, view.visible) : previous;
    return last?.source === input && last.value === value ? last : { source: input, value };
  });
  effect(() => {
    const { value, source } = snapshot();
    if (value && (source.manual || value !== source.value)) persist(value);
  });
  return {
    read: () => snapshot().value,
    mark: (value: ReadState) => source.set({ value, manual: true }),
    restore: (value: ReadState | null) => source.set({ value, manual: false }),
  };
}

export function rosterMarker(agent: Summary, read: ReadState | null, pending: boolean) {
  if (pending) return "pending";
  if (read?.[agent.id] === manualUnread) return "unread";
  if (agent.lastIncomingId && read && Object.hasOwn(read, agent.id) && read[agent.id] !== agent.lastIncomingId) return "unread";
  return null;
}

// Incoming IDs come from the daemon. A manual reminder survives focus and
// polling, including in a conversation that has never received a reply.
export const manualUnread = "manual:unread";

export function restorePins(value: string | null | undefined, main: string): string[] {
  try {
    const pins = JSON.parse(value || "null");
    if (Array.isArray(pins) && pins.every(id => typeof id === "string")) return [...new Set<string>(pins)].filter(id => id !== main);
  } catch { /* Ignore malformed storage. */ }
  return [];
}

export function sidebarAgents<T extends { id: string }>(agents: T[], main: string, pins: string[]): T[] {
  const remaining = new Map(agents.filter(a => a.id !== main).map(a => [a.id, a]));
  const ordered: T[] = [];
  for (const id of pins) {
    const agent = remaining.get(id);
    if (agent) {
      ordered.push(agent);
      remaining.delete(id);
    }
  }
  return [...ordered, ...remaining.values()];
}
