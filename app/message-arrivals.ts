type Row = { id: string; replyTo: string; text: string; content?: readonly unknown[] | null };
type Snapshot = { selectedAgentId: string; messages: readonly Row[] };
type Options = { older: boolean; reducedMotion: boolean; replyTo?: string };

const hasBody = (row: Row) => !!(row.text || row.content?.length);

export function createMessageArrivals(now = () => Date.now()) {
  const pending = new Map<string, number>();
  return {
    clear() { pending.clear(); },
    update(previous: Snapshot | null, next: Snapshot, options: Options) {
      if (!previous || previous.selectedAgentId !== next.selectedAgentId || options.older || options.reducedMotion) {
        pending.clear();
        return;
      }
      if (previous.messages === next.messages) return;
      // A stream can exist for several polls before its first visible content.
      const visible = new Set<string>();
      for (const row of previous.messages) if (hasBody(row)) visible.add(row.id);
      const time = now();
      for (const [id, expires] of pending) if (expires <= time) pending.delete(id);
      for (const row of next.messages) {
        if (!hasBody(row) || visible.has(row.id) || (row.replyTo && row.replyTo !== options.replyTo)) continue;
        pending.set(row.id, time + 350);
      }
    },
    take(id: string) {
      // Virtualized rows mounted later while reading history should appear at rest.
      const expires = pending.get(id);
      pending.delete(id);
      return expires !== undefined && expires > now();
    },
  };
}

// Only an append at the visible tail should take over the list's bottom anchor.
// Removing a row, prepending history or updating streaming text isn't an arrival.
export function appendedTail(before: readonly Row[], after: readonly Row[]) {
  const tail = after.at(-1);
  return !!tail && !!before.length && hasBody(tail) && tail.id !== before.at(-1)?.id
    && !before.some(row => row.id === tail.id);
}
