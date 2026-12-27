export const searchLimit = 100;

// One extra result distinguishes a full page from a truncated one. Older
// daemons ignore the limit, so enforce it here as well.
export function searchPage<T extends { kind: string }>(found: T[], groups: readonly (readonly [string, string])[]) {
  let capped = false;
  const hits = groups.flatMap(([kind]) => {
    const rows = found.filter(hit => hit.kind === kind);
    if (kind === "agent" || rows.length <= searchLimit) return rows;
    capped = true;
    return rows.slice(0, searchLimit);
  });
  return { hits, capped };
}

type SearchFile = { kind: string; agentId: string; id: string };

export async function fileStillMatches(file: SearchFile, read: (limit?: number) => Promise<SearchFile[]>) {
  const matches = (hit: SearchFile) => hit.kind === "file" && hit.agentId === file.agentId && hit.id === file.id;
  const latest = await read(searchLimit + 1);
  if (latest.some(matches)) return true;
  // Newer files may push a selected result beyond the visible page.
  return latest.filter(hit => hit.kind === "file").length > searchLimit && (await read()).some(matches);
}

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
