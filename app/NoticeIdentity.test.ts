import { expect, test } from "nsh/test";
import { reconnectId, sameNotice } from "./notice-identity";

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
