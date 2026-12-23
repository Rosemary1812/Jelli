import { expect, test } from "nsh/test";
import { duplicateSessionNotice, readySendMode } from "./chat-notices";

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

test("send waits for a known, stable mode instead of the default", async () => {
  let known = false, changing = false, mode = "steer";
  const read = Promise.resolve();
  expect(await readySendMode(read, () => known, () => changing, () => mode)).toBe(undefined);
  known = true; mode = "queue";
  expect(await readySendMode(read, () => known, () => changing, () => mode)).toBe("queue");
  changing = true;
  expect(await readySendMode(read, () => known, () => changing, () => mode)).toBe(undefined);
});
