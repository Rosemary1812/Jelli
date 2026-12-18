export type DebugEvent = {
  id: number;
  at: string;
  kind: string;
  from: string;
  to: string;
  taskId: string;
  status: string;
  detail: string;
};

export function taskTree<T extends { id: string; parentId: string }>(tasks: T[]) {
  const children = new Map<string, T[]>();
  const ids = new Set(tasks.map(task => task.id));
  for (const task of tasks) {
    const siblings = children.get(task.parentId) ?? [];
    siblings.push(task);
    children.set(task.parentId, siblings);
  }
  const seen = new Set<string>();
  const result: { task: T; depth: number }[] = [];
  function visit(task: T, depth: number) {
    if (seen.has(task.id)) return;
    seen.add(task.id);
    result.push({ task, depth });
    for (const child of children.get(task.id) ?? []) visit(child, depth + 1);
  }
  // The selected agent's snapshot can omit a parent outside its scope.
  for (const task of tasks) if (!ids.has(task.parentId)) visit(task, 0);
  for (const task of tasks) if (!seen.has(task.id)) visit(task, 0);
  return result;
}

export const isError = (event: DebugEvent) =>
  /error|failed|denied|rejected|decline|expired|timeout|interrupted/.test(event.status) || event.kind === "error" || event.detail === "运行异常";

export function filterEvents(events: DebugEvent[], tab: string, query: string, name: (id: string) => string) {
  const term = query.trim().toLowerCase();
  return events.filter(event => {
    if (tab === "通信" && !(event.from && event.to && event.from !== event.to)) return false;
    if (tab === "工具" && event.kind !== "tool") return false;
    if (tab === "异常" && !isError(event)) return false;
    return !term || [event.kind, event.status, event.taskId, event.from, event.to, name(event.from),
      name(event.to), event.detail].some(value => value.toLowerCase().includes(term));
  }).reverse();
}
