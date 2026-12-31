import { expect, test } from "nsh/test";
import { signal } from "nsh";
import { createWindowRefresh, waitForRevision } from "./window-refresh";

test("sending waits for a successful page requested after reveal", () => {
  const hidden = signal(false);
  const window = createWindowRefresh(hidden);
  window.beginRead()();
  expect(window.pending()).toBe(false);
  const before = window.beginRead();
  hidden.set(true);
  const background = window.beginRead();
  expect(window.hidden()).toBe(true);
  hidden.set(false);
  before();
  background();
  expect(window.pending()).toBe(true);
  const current = window.beginRead();
  expect(window.pending()).toBe(true);
  current();
  expect(window.pending()).toBe(false);
});

test("a second hide invalidates the first reveal without blocking the new read", () => {
  const hidden = signal(false);
  const window = createWindowRefresh(hidden);
  const previous = window.beginRead();
  hidden.set(true);
  expect(window.hidden()).toBe(true);
  hidden.set(false);
  const first = window.beginRead();
  hidden.set(true);
  expect(window.hidden()).toBe(true);
  hidden.set(false);
  previous();
  first();
  expect(window.pending()).toBe(true);
  window.beginRead()();
  expect(window.pending()).toBe(false);
});

test("a busy long poll falls back to one snapshot and the next poll can succeed", async () => {
  let reads = 0;
  const refresh = async () => { reads++; };
  const busy = async () => { throw new Error("busy"); };
  expect(await waitForRevision(busy, refresh)).toBe(null);
  expect(await waitForRevision(async () => 0, refresh)).toBe(0);
  expect(reads).toBe(1);
});

test("a failed snapshot after a failed wait still reports a connection error", async () => {
  let message = "";
  try {
    await waitForRevision(
      async () => { throw new Error("busy"); },
      async () => { throw new Error("disconnected"); },
    );
  } catch (error) { message = String(error); }
  expect(message.includes("disconnected")).toBe(true);
});
