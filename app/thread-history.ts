import { computed, effect, linkedSignal } from "nsh";
import type { PersonalModule } from "personal/native";

type Page = NonNullable<Awaited<ReturnType<PersonalModule["threadPage"]>>>;
export type ThreadTarget = { agent: string; root: string; epoch: number; boundary: number; lazy?: boolean };

// A thread owns only rows preceding the main list. A late response cannot be
// attached to a new thread or to a list that has since loaded older rows.
export function createThreadHistory(
  source: () => ThreadTarget | undefined,
  read: PersonalModule["threadPage"],
  stale: () => void,
  report: (error: string) => void,
) {
  const current = computed<ThreadTarget | undefined>(previous => {
    const next = source();
    if (previous && next && previous.agent === next.agent && previous.root === next.root &&
        previous.epoch === next.epoch && previous.boundary === next.boundary) return previous;
    return next;
  });
  const page = linkedSignal<Page | undefined>(() => { current(); return undefined; });
  let pending: ThreadTarget | undefined;
  async function load(target: ThreadTarget | undefined, previous?: Page) {
    if (!target || pending === target) return;
    const before = previous?.start ?? target.boundary;
    if (!before) return;
    pending = target;
    try {
      const result = await read(target.agent, target.root, target.epoch, before);
      if (current() !== target) return;
      if (!result) { stale(); return; }
      page.set({ start: result.start, messages: [...result.messages, ...(previous?.messages ?? [])] });
    } catch (error) {
      if (current() === target) report(String(error));
    } finally {
      if (pending === target) pending = undefined;
    }
  }
  effect(() => {
    const target = current();
    // A full list already has a viewport. Do not prepend while NSH is
    // measuring its newest rows. Short threads may need older replies to fill it.
    if (target && !target.lazy) void load(target);
  });
  return { page, current, older: () => load(current(), page()) };
}
