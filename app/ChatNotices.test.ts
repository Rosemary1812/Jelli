import { expect, test } from "nsh/test";
import { duplicateSessionNotice } from "./chat-notices";

test("deduplicates writer errors only when their thread IDs match", () => {
  const conflict = "thread-store conflict: thread abc already has an active writer";
  expect(duplicateSessionNotice("thread abc already has an active writer", conflict)).toBe(true);
  expect(duplicateSessionNotice("thread xyz already has an active writer", conflict)).toBe(false);
  expect(duplicateSessionNotice("thread abc already has a live local writer", conflict)).toBe(true);
  expect(duplicateSessionNotice("already has an active writer", conflict)).toBe(false);
  expect(duplicateSessionNotice("failed", "another operation failed")).toBe(false);
  expect(duplicateSessionNotice("same error", "same error")).toBe(true);
  expect(duplicateSessionNotice("", "")).toBe(false);
});
