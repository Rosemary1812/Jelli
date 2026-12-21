// A notification or search can request a larger history window than the one
// on screen. If a newer poll wins, read that destination again. Apply it in
// the same turn as the version check so another poll cannot slip in between.
export async function visitDestination<T extends { sequence: number }>(
  read: () => Promise<T | null>,
  revision: () => number,
  current: () => boolean,
  apply: (page: T) => boolean | Promise<boolean>,
): Promise<boolean> {
  while (current()) {
    const before = revision();
    const page = await read();
    if (!current() || !page) return false;
    if (page.sequence >= revision()) return apply(page);
    // No concurrent update can explain a response older than the request.
    if (page.sequence < before) return false;
  }
  return false;
}
