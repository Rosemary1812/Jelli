import { computed, signal } from "nsh";
import type { PersonalModule } from "personal/native";

type Delivery = { agent_id: string; text: string; status: string };
export type Message = {
  id: string; role: "user" | "assistant"; agent_id: string; text: string; created_at: string;
  question_id: string; status: string; options: string[]; answer: string; reply_to: string;
  deliveries: Delivery[];
};
type Approval = { id: string; detail: string; owner: string };
type ChannelState = { approvals?: Approval[]; sequence: number; messages: Message[]; busy: boolean; error: string };
type Draft = { text: string; quote: string; sequence: number; request: string };
const draftKey = "decision-channel";
const empty = (): Draft => ({ text: "", quote: "", sequence: 0, request: "" });

export function createChannel(client: PersonalModule, saveDraft = (key: string, text: string) => client.saveDraft(key, text)) {
  const active = signal(false), state = signal<ChannelState | null>(null);
  const draft = signal(empty()), sending = signal(false);
  const readError = signal(""), sendError = signal("");
  let loaded = false, reading: Promise<void> | undefined;
  function apply(raw: string) {
    const next = JSON.parse(raw) as ChannelState;
    if (state() && next.sequence < state()!.sequence) return;
    if (!state() && !draft().sequence && draft().text && !draft().request) {
      save({ ...draft(), sequence: next.sequence });
    }
    state.set(next);
  }
  async function refresh(sequence?: number) {
    if (!active()) return;
    // A workspace revision may arrive while the previous read is still in flight.
    // Recheck it against the settled channel state: there may be no further wakeup.
    while (reading) await reading;
    if (!active() || (sequence !== undefined && sequence <= (state()?.sequence ?? -1) && !readError())) return;
    reading = read().finally(() => { reading = undefined; });
    await reading;
  }
  async function read() {
    try {
      apply(await client.channelRead());
      readError.set("");
    } catch (e) { readError.set(String(e)); }
  }
  async function open() {
    if (!loaded) {
      loaded = true;
      try {
        const saved = client.draft(draftKey);
        if (saved) draft.set(JSON.parse(saved) as Draft);
      } catch (e) { sendError.set(String(e)); }
    }
    active.set(true);
    await refresh();
  }
  function save(value: Draft) {
    draft.set(value);
    try { saveDraft(draftKey, value.text || value.quote ? JSON.stringify(value) : ""); }
    catch (e) { sendError.set(String(e)); }
  }
  function edit(text: string, quote = draft().quote) {
    sendError.set("");
    const anchor = draft().text && draft().quote === quote ? draft().sequence : state()?.sequence ?? 0;
    save({ text, quote, sequence: anchor, request: "" });
  }
  async function send() {
    const source = draft();
    if (!source.text.trim() || !state() || sending()) return;
    const pending = source.request ? source : { ...source, request: client.newId() };
    sendError.set("");
    save(pending);
    sending.set(true);
    try {
      apply(await client.channelSend(pending.request, pending.text, pending.quote, pending.sequence));
      if (draft().request === pending.request) save(empty());
    } catch (e) { sendError.set(String(e)); }
    finally { sending.set(false); }
  }
  const deciding = signal(false);
  async function decide(approval: Approval, accept: boolean) {
    if (deciding()) return;
    deciding.set(true);
    sendError.set("");
    try {
      await client.approve(approval.owner, approval.id, accept);
      await refresh();
    } catch (e) { sendError.set(String(e)); }
    finally { deciding.set(false); }
  }
  const byId = computed(() => new Map((state()?.messages ?? []).map(m => [m.id, m])));
  return { decide, deciding, active, state, draft, sending, open, refresh, edit, send, byId,
    error: () => sendError() || readError() || state()?.error || "" };
}
