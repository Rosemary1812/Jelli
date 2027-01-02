type Row = { id: string; role: string; relatedTaskId: string; exchangeFrom: string };
type Task = { id: string; title: string };

// The requester answers a hidden agent report. Match the exact input ID,
// including the multipart envelope used by messaging.rs, across history pages.
export function taskSources(rows: Row[], history: Row[], tasks: Task[], cards: ReadonlyMap<string, unknown>) {
  const labels = new Map<string, Task>();
  const byId = new Map(tasks.map(task => [task.id, task]));
  const reports = new Map<string, string>();
  for (const m of history) {
    if (m.role === "agent" && !m.exchangeFrom && m.relatedTaskId) reports.set(m.id, m.relatedTaskId);
  }
  let previous: string | undefined;
  for (const m of rows) {
    let task: Task | undefined;
    if (!m.exchangeFrom && (m.role === "assistant" || m.role === "agent") && !cards.has(m.id)) {
      const turn = m.role === "assistant" && m.id.match(/^reply:(?:part:[^:]+:)?(.+)$/)?.[1];
      const id = m.relatedTaskId || (turn && reports.get(turn));
      if (id) task = byId.get(id);
    }
    if (task?.title.trim() && previous !== task.id) labels.set(m.id, task);
    previous = task?.id;
  }
  return labels;
}
