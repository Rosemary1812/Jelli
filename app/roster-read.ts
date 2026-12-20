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
    if (Object.hasOwn(previous, agent.id) && (previous[agent.id] === incoming || (agent.id !== visible && incoming))) continue;
    if (next === previous) next = { ...previous };
    next[agent.id] = incoming;
  }
  return next;
}

export function rosterMarker(agent: Summary, read: ReadState | null, pending: boolean) {
  if (pending) return "pending";
  if (agent.lastIncomingId && read && Object.hasOwn(read, agent.id) && read[agent.id] !== agent.lastIncomingId) return "unread";
  return null;
}
