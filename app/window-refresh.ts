import { computed, signal } from "nsh";

// A page requested before the window reappeared cannot confirm its current permissions.
export function createWindowRefresh(isHidden: () => boolean) {
  const hidden = computed(isHidden);
  const visibleSession = computed(() => hidden() ? null : Symbol());
  const confirmed = signal<symbol | null>(null);
  function beginRead() {
    const session = visibleSession();
    return () => {
      if (session && session === visibleSession()) confirmed.set(session);
    };
  }
  return {
    hidden: () => visibleSession() === null,
    pending: () => !visibleSession() || visibleSession() !== confirmed(),
    beginRead,
  };
}

// A rejected long poll can mean only the wait worker was unavailable.
// Let a direct snapshot determine connectivity before disabling user controls.
export async function waitForRevision(wait: () => Promise<number>, refresh: () => Promise<void>) {
  try {
    return await wait();
  } catch {
    await refresh();
    return null;
  }
}
