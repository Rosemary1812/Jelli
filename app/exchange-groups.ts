type Row = { id: string; role: string; exchangeFrom: string; exchangeTo: string };

export function peerOf(m: Row, me: string) {
  return m.exchangeFrom === me ? m.exchangeTo : m.exchangeTo === me ? m.exchangeFrom : "";
}

// Keep the first message as the history anchor even as more replies arrive.
export function groupExchanges<T extends Row>(transcript: T[], me: string) {
  const rows: T[] = [];
  const counts = new Map<string, number>();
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
      counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
    }
  }
  return { rows, counts };
}
