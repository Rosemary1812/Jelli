// A slow history read can lose every race against a streaming conversation.
// Pause new background polls only after losing once. A direct action, an
// already running request or a page load may still advance the revision.
export function createNavigation() {
  const retries = new Set<() => boolean>();
  function deferPolling() {
    for (const current of retries) if (current()) return true;
    return false;
  }

  async function visitDestination<T extends { sequence: number }>(
    read: () => Promise<T | null>,
    revision: () => number,
    current: () => boolean,
    apply: (page: T) => boolean | Promise<boolean>,
  ): Promise<boolean> {
    try {
      while (current()) {
        const before = revision();
        const page = await read();
        if (!current() || !page) return false;
        // Apply in the same turn as the version check.
        if (page.sequence >= revision()) return apply(page);
        if (page.sequence < before) return false;
        retries.add(current);
      }
      return false;
    } finally {
      retries.delete(current);
    }
  }
  return { visitDestination, deferPolling };
}
