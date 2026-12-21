type Schedule = (ms: number, run: () => Promise<void>) => () => void;

const later: Schedule = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

// One lifetime per query. Revision changes can request a follow-up but must
// never postpone a scheduled read or discard a result already on its way.
export function scheduleSearch<T>(
  read: () => Promise<T>,
  show: (value: T) => void,
  fail: (error: unknown) => void,
  schedule: Schedule = later,
) {
  let active = true, running = false, changed = false;
  let cancel: (() => void) | undefined;
  function refresh() {
    if (!active || cancel) return;
    if (running) changed = true;
    else cancel = schedule(250, run);
  }
  async function run() {
    cancel = undefined;
    running = true;
    changed = false;
    try {
      const value = await read();
      if (active) show(value);
    } catch (error) {
      if (active) fail(error);
    } finally {
      running = false;
      if (changed) refresh();
    }
  }
  cancel = schedule(60, run);
  return {
    refresh,
    stop() { active = false; cancel?.(); },
  };
}
