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
