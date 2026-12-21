import type { PersonalModule } from "personal/native";

// Keep the native pending map authoritative across window switches and reloads.
export function createDraftWriter(client: PersonalModule, report: (message: string) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false, writing = false;
  const sending = new Map<string, symbol>();

  function schedule() {
    if (!writing && timer === undefined) timer = setTimeout(flush, 120);
  }
  async function flush() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (writing || !dirty) return;
    dirty = false;
    writing = true;
    let failed = false;
    try { await client.flushDrafts(); }
    catch (error) { failed = true; report(String(error)); }
    finally {
      writing = false;
      if (dirty) schedule();
      else if (failed) dirty = true; // Retry on close or the next edit, without a tight loop.
    }
  }
  function finish() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    dirty = false;
    client.flushDraftsSync();
  }
  function save(key: string, text: string) {
    sending.delete(key);
    client.saveDraft(key, text);
    dirty = true;
    schedule();
  }
  // Re-typing identical text before send completes is still a new draft.
  function beginSend(key: string) {
    const ticket = Symbol();
    sending.set(key, ticket);
    return (sent: boolean) => {
      if (sending.get(key) !== ticket) return false;
      sending.delete(key);
      if (sent) save(key, "");
      return sent;
    };
  }
  return { save, beginSend, flush, finish };
}
