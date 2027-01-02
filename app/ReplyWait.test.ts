import { expect, test } from "nsh/test";
import type { DesktopState } from "./desktop-state";
import { firstReply, sharesWaitRow, waitingInput } from "./reply-wait";

const request = { id: "B", agent: "main", replyTo: "" };
const input = { id: "B", role: "user", text: "Hello", status: "sending", replyTo: "" };
const answer = { ...input, role: "assistant", id: "reply:B", status: "sent" };
const chat = (...messages: typeof input[]) => ({
  messages: messages as DesktopState["messages"], selectedAgentId: "main", mainStatus: "running", approvals: [],
});

test("sending starts immediately, but only for this agent and a pending chat", () => {
  expect(waitingInput(chat(), request)?.id).toBe("B");
  expect(waitingInput(chat(), { ...request, agent: "other" })).toBe(undefined);
  expect(waitingInput(chat(), null)).toBe(undefined);
  for (const status of ["failed", "paused", "not_sent", "sent", "interrupted", "cancelled"])
    expect(waitingInput(chat({ ...input, status }), request)).toBe(undefined);
  for (const mainStatus of ["error", "stopping"])
    expect(waitingInput({ ...chat(input), mainStatus }, null)).toBe(undefined);
});

test("a queued input waits through the earlier reply and ends on its own first visible answer", () => {
  const earlier = { ...answer, id: "reply:A" };
  for (const status of ["queued", "sending"]) {
    const pending = chat({ ...input, status }, earlier, { ...answer, text: "" });
    expect(waitingInput(pending, null)?.id).toBe("B");
    expect(firstReply(pending, input)).toBe(undefined);
  }
  const done = chat(input, earlier, answer, { ...answer, id: "reply:part:1:B" });
  expect(waitingInput(done, null)).toBe(undefined);
  expect(firstReply(done, input)?.id).toBe("reply:B");
});

test("a guided reply belongs to the quoted thread, even when sharing another turn ID", () => {
  const guide = { ...input, status: "guided", replyTo: "root" };
  expect(waitingInput(chat(guide, answer), null)?.replyTo).toBe("root");
  expect(firstReply(chat(guide, { ...answer, replyTo: "root", id: "reply:A" }), guide)?.id).toBe("reply:A");
  expect(firstReply(chat(input, { ...answer, status: "interrupted" }), input)).toBe(undefined);
});

test("a result predating guided input cannot end the wait", () => {
  const guide = { ...input, status: "guided" };
  const stale = { ...answer, id: "reply:A", status: "outdated" };
  const fresh = { ...answer, id: "reply:part:1:A" };
  expect(waitingInput(chat(guide, stale), null)?.id).toBe("B");
  expect(firstReply(chat(guide, stale), guide)).toBe(undefined);
  expect(firstReply(chat(guide, stale, fresh), guide)?.id).toBe(fresh.id);
});

test("an earlier turn's image cannot dismiss the next wait, including IDs with a shared suffix", () => {
  const photo = (turn: string) => ({
    ...answer, id: "presentation:sample:" + turn, text: "", content: [{ kind: "files" }],
  });
  const earlier = photo("A:B"), own = photo(input.id);
  for (const status of ["queued", "sending"]) {
    const pending = chat({ ...input, status }, earlier);
    expect(waitingInput(pending, null)?.id).toBe(input.id);
    expect(firstReply(pending, input)).toBe(undefined);
    const done = chat({ ...input, status }, earlier, own);
    expect(firstReply(done, input)?.id).toBe(own.id);
    expect(waitingInput(done, null)).toBe(undefined);
  }
});

test("only the trailing text bubble with enough horizontal space can share the waiting row", () => {
  expect(sharesWaitRow(input, input, 640)).toBe(true);
  expect(sharesWaitRow(input, input, 480)).toBe(false);
  expect(sharesWaitRow(input, answer, 640)).toBe(false);
  expect(sharesWaitRow(input, { ...input, content: [{}] }, 640)).toBe(false);
  expect(sharesWaitRow(input, undefined, 640)).toBe(false);
});
