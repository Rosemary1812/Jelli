import { expect, test } from "nsh/test";
import { reconnectId, sameNotice, sessionRecoveryKey } from "./notice-identity";

test("task links preserve a cancelled wait and a pending probe for the same failed input", () => {
  const error = "thread abc already has an active writer";
  const input = { id: "blocked", role: "user", statusDetail: error, exchangeFrom: "" };
  const state = { piSession: "abc", settings: { kernel: "codex" }, mainStatus: "error", error, messages: [input] };
  const key = sessionRecoveryKey("a", state);
  state.messages.push({ id: "task-link", role: "agent", statusDetail: "", exchangeFrom: "" });
  state.messages.push({ ...input, id: "remote", exchangeFrom: "other" });
  expect(sessionRecoveryKey("a", state)).toBe(key);
  expect(sessionRecoveryKey("b", state) === key).toBe(false);
  expect(sessionRecoveryKey("a", { ...state, piSession: "xyz" }) === key).toBe(false);
  expect(sessionRecoveryKey("a", { ...state, settings: { kernel: "pi" } }) === key).toBe(false);
  expect(sessionRecoveryKey("a", { ...state, error: "other" }) === key).toBe(false);
  expect(sessionRecoveryKey("a", { ...state, mainStatus: "running" }) === key).toBe(false);
  state.messages.push({ ...input, id: "next" });
  expect(sessionRecoveryKey("a", state) === key).toBe(false);
});

test("deduplicates only the same known session error", () => {
  const error = "thread-store conflict: thread abc already has an active writer";
  expect(sameNotice("thread abc already has an active writer", error)).toBe(true);
  expect(sameNotice("thread xyz already has an active writer", error)).toBe(false);
  expect(sameNotice("thread abc already has a live local writer", error)).toBe(true);
  expect(sameNotice("already has an active writer", error)).toBe(false);
  expect(sameNotice("same error", "same error")).toBe(true);
  expect(sameNotice("failed", "another failed")).toBe(false);
  expect(sameNotice("", "")).toBe(false);
});


test("backend and agent recovery buttons stay uniquely selectable", () => {
  expect(reconnectId("backend", true)).toBe("reconnect");
  expect(reconnectId("session", true)).toBe("session-reconnect");
  expect(reconnectId("stopping", true)).toBe("stopping-reconnect");
  expect(reconnectId("session", false)).toBe("reconnect");
  expect(reconnectId("stopping", false)).toBe("reconnect");
});
