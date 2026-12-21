type Row = { id: string; role: string; exchangeFrom: string; exchangeTo: string };

export function peerOf(m: Row, me: string) {
  return m.exchangeFrom === me ? m.exchangeTo : m.exchangeTo === me ? m.exchangeFrom : "";
}

// The remote suffix spans all history. An older remote row may belong to
// a turn whose user message is still off-page, so group only the loaded
// window. Keep the full timeline available for the private conversation.
export function exchangeTimeline<T extends Row>(rows: T[], localCount: number, time: (m: T) => number) {
  if (!rows.some(m => m.exchangeFrom)) return { all: rows, page: rows };
  // Stable ordering keeps local rows first on timestamp ties.
  const ordered = rows.map((m, index) => ({ m, index, at: time(m) })).sort((a, b) => a.at - b.at);
  const all = ordered.map(entry => entry.m);
  const start = localCount ? ordered.findIndex(entry => entry.index < localCount) : 0;
  return { all, page: start > 0 ? all.slice(start) : all };
}

// Keep the first message as the history anchor even as more replies arrive.
export function groupExchanges<T extends Row>(transcript: T[], me: string) {
  const rows: T[] = [];
  const counts = new Map<string, number>();
  const mergedInto = new Map<string, string>();
  const anchors = new Map<string, string>();
  for (const m of transcript) {
    const peer = peerOf(m, me);
    if (!peer) {
      if (m.role === "user") anchors.clear();
      rows.push(m);
      continue;
    }
    const anchor = anchors.get(peer);
    if (anchor === undefined) {
      anchors.set(peer, m.id);
      counts.set(m.id, 1);
      rows.push(m);
    } else {
      mergedInto.set(m.id, anchor);
      counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
    }
  }
  function indexOf(id: string) {
    const visible = mergedInto.get(id) ?? id;
    return rows.findIndex(m => m.id === visible);
  }
  return { rows, counts, indexOf };
}
