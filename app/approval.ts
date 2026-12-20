export type Request = { id: string; detail: string; method?: string; options?: string[] };

// Snapshots combine multiple tasks. Keep known requests in their original
// order even when another task inserts a request ahead of the visible one.
export function createApprovalQueue() {
  let ids: string[] = [], completed = 0;
  return <T extends Request>(requests: readonly T[]) => {
    const pending = new Map(requests.map(a => [a.id, a]));
    const remaining = ids.filter(id => pending.has(id));
    completed = remaining.length ? completed + ids.length - remaining.length : 0;
    const ordered = remaining.map(id => pending.get(id)!);
    for (const id of remaining) pending.delete(id);
    ordered.push(...pending.values());
    ids = ordered.map(item => item.id);
    return { first: ordered[0], current: completed + 1, total: completed + ids.length };
  };
}

// Only engine confirmations use options as decisions. Task questions carry answer text.
export function allowsOnce(request: Request) {
  return request.method !== "confirm" || !request.options?.length || request.options.includes("accept");
}

const execution = "item/commandExecution/requestApproval";
export function commandDetails(request: Request) {
  if (request.method === execution) return { command: request.detail, context: "", host: "", environment: "" };
  if (request.method !== "confirm" || !request.detail.startsWith(execution + "\n")) return null;
  try {
    const data = JSON.parse(request.detail.slice(execution.length + 1));
    const host = data.networkApprovalContext?.host;
    const protocol = data.networkApprovalContext?.protocol;
    if ((protocol != null && typeof protocol !== "string") ||
        (data.environmentId != null && typeof data.environmentId !== "string")) return null;
    if ((!host && (typeof data.command !== "string" || !data.command.trim())) ||
        data.additionalPermissions != null || (data.kind != null && data.kind !== "command") ||
        (data.networkApprovalContext != null && (typeof host !== "string" || !host.trim()))) return null;
    return {
      command: typeof data.command === "string" ? data.command : "",
      context: [data.reason, data.cwd].filter(value => typeof value === "string" && value).join("\n"),
      host: protocol ? `${protocol}://${host}` : (host ?? "") as string,
      environment: (data.environmentId ?? "") as string,
    };
  } catch { return null; }
}
