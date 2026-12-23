import { expect, test } from "nsh/test";
import { sameNotice } from "./notice-identity";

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
