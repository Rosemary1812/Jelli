import { computed, effect, linkedSignal } from "nsh";
import type { JelliModule } from "jelli/native";

type Page = NonNullable<Awaited<ReturnType<JelliModule["threadPage"]>>>;
export type ThreadTarget = { agent: string; root: string; epoch: number; boundary: number; lazy?: boolean };

// Changing Scroll to List remounts at the tail. Defer it while reading older
// replies, then reconsider on the next update at the tail or when reopened.
export function useThreadList(rows: number, following: boolean, previous?: boolean, paged = false) {
  // List anchors prepended rows, so mount it before the first history page arrives.
  if (paged) return true;
  return !following && previous !== undefined ? previous : rows > 24;
}

// A thread owns only rows preceding the main list. A late response cannot be
// attached to a new thread or to a list that has since loaded older rows.
export function createThreadHistory(
  source: () => ThreadTarget | undefined,
  read: JelliModule["threadPage"],
  stale: () => void,
  report: (error: string) => void,
) {
  const current = computed<ThreadTarget | undefined>(previous => {
    const next = source();
    if (previous && next && previous.agent === next.agent && previous.root === next.root &&
        previous.epoch === next.epoch && previous.boundary === next.boundary) return previous;
    return next && { ...next };
  });
  // A delivery status change can bump the epoch without moving the main list.
  // Keep the old rows mounted only while the same thread owns this range.
  const range = computed<ThreadTarget | undefined>(previous => {
    const next = current();
    return previous && next && previous.agent === next.agent && previous.root === next.root &&
      previous.boundary === next.boundary ? previous : next;
  });
  type Loaded = { target: ThreadTarget; page: Page; depth: number };
  const loaded = linkedSignal<Loaded | undefined>(() => { range(); return undefined; });
  const page = computed(() => loaded()?.page);
  let pending: { target: ThreadTarget; range: ThreadTarget | undefined; depth: number } | undefined;
  async function load(target: ThreadTarget | undefined, previous?: Loaded) {
    if (!target || pending?.target === target) return;
    const base = previous?.target === target ? previous : undefined;
    let before = base?.page.start ?? target.boundary;
    if (!before) return;
    let depth = base?.depth ?? 0;
    // Preserve an in-flight scroll across an epoch change, too.
    const requested = pending && pending.range === range() ? pending.depth : undefined;
    const limit = requested ?? (base ? depth + 1 : previous?.depth ?? 1);
    pending = { target, range: range(), depth: limit };
    try {
      // Rebuild the same number of pages from a fresh cursor. Publish once:
      // intermediate pages would unmount the reader's current scroll anchor.
      const pages: Page[] = base ? [base.page] : [];
      while (before && depth < limit) {
        const result = await read(target.agent, target.root, target.epoch, before);
        if (current() !== target) return;
        if (!result || result.start >= before) { stale(); return; }
        depth++;
        pages.push(result);
        before = result.start;
      }
      const messages = pages.reverse().flatMap(part => part.messages);
      loaded.set({ target, page: { start: before, messages }, depth });
    } catch (error) {
      if (current() === target) report(String(error));
    } finally {
      if (pending?.target === target) pending = undefined;
    }
  }
  effect(() => {
    const target = current(), previous = loaded();
    // A new long thread waits for the first scroll. A previously expanded
    // thread refreshes even if enough rows already fill the viewport.
    if (!target || previous?.target === target) return;
    if (!target.lazy || previous || pending?.range === range()) void load(target, previous);
  });
  return { page, current, older: () => load(current(), loaded()) };
}
