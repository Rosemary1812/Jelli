import { expect, test } from "nsh/test";
import { visitDestination } from "./navigation";

test("a newer workspace revision cannot swallow an older notification or search target", async () => {
  let sequence = 1, reads = 0;
  const visited: number[] = [];
  const opened = await visitDestination(async () => {
    const page = { sequence, messages: ["older", "latest"] };
    if (++reads === 1) sequence++;
    return page;
  }, () => sequence, () => true, page => {
    visited.push(page.sequence);
    return page.messages.includes("older");
  });
  expect(opened).toBe(true);
  expect(visited).toEqual([2]);
  expect(reads).toBe(2);
});

test("switching agents while the retry is in flight cancels navigation", async () => {
  let sequence = 1, active = true;
  const opened = await visitDestination(async () => {
    const page = { sequence };
    if (sequence === 1) sequence++; else active = false;
    return page;
  }, () => sequence, () => active, () => { throw Error("stale navigation"); });
  expect(opened).toBe(false);
});

test("no notification acknowledgement until the destination can scroll", async () => {
  const opened = await visitDestination(async () => ({ sequence: 1 }), () => 1, () => true, async () => false);
  expect(opened).toBe(false);
});

test("a stale backend cannot cause endless navigation retries", async () => {
  let calls = 0;
  const opened = await visitDestination(async () => {
    calls++;
    return { sequence: 4 };
  }, () => 5, () => true, () => { throw Error("stale page"); });
  expect(opened).toBe(false);
  expect(calls).toBe(1);
});
