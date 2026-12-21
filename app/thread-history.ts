import { signal } from "nsh";
import type { PersonalModule } from "personal/native";

type Page = NonNullable<Awaited<ReturnType<PersonalModule["threadPage"]>>>;
type Target = { agent: string; root: string; epoch: number; boundary: number };

// A thread owns only rows preceding the main list. A late response cannot be
// attached to a new thread or to a list that has since loaded older rows.
export function createThreadHistory(
  read: PersonalModule["threadPage"],
  stale: () => void,
  report: (error: string) => void,
) {
  const page = signal<Page | undefined>(undefined);
  let current: Target | undefined;
  let pending: Target | undefined;
  async function load(target: Target | undefined, previous?: Page) {
    if (!target || pending === target) return;
    const before = previous?.start ?? target.boundary;
    if (!before) return;
    pending = target;
    try {
      const result = await read(target.agent, target.root, target.epoch, before);
      if (current !== target) return;
      if (!result) { stale(); return; }
      page.set({ start: result.start, messages: [...result.messages, ...(previous?.messages ?? [])] });
    } catch (error) {
      if (current === target) report(String(error));
    } finally {
      if (pending === target) pending = undefined;
    }
  }
  function select(target?: Target) {
    if (current === target || (current && target && current.agent === target.agent &&
        current.root === target.root && current.epoch === target.epoch && current.boundary === target.boundary)) return;
    current = target;
    page.set(undefined);
    void load(target);
  }
  return { page, select, older: () => load(current, page()) };
}
