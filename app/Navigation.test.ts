import { expect, test } from "nsh/test";
import { createNavigation } from "./navigation";

test("a newer workspace revision cannot swallow an older notification or search target", async () => {
  let sequence = 1, reads = 0;
  const visited: number[] = [];
  const opened = await createNavigation().visitDestination(async () => {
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
  const opened = await createNavigation().visitDestination(async () => {
    const page = { sequence };
    if (sequence === 1) sequence++; else active = false;
    return page;
  }, () => sequence, () => active, () => { throw Error("stale navigation"); });
  expect(opened).toBe(false);
});

test("no notification acknowledgement until the destination can scroll", async () => {
  const opened = await createNavigation().visitDestination(async () => ({ sequence: 1 }), () => 1, () => true, async () => false);
  expect(opened).toBe(false);
});

test("a stale backend cannot cause endless navigation retries", async () => {
  let calls = 0;
  const opened = await createNavigation().visitDestination(async () => {
    calls++;
    return { sequence: 4 };
  }, () => 5, () => true, () => { throw Error("stale page"); });
  expect(opened).toBe(false);
  expect(calls).toBe(1);
});

test("continuous background updates yield to an anchored retry, then catch up", async () => {
  const { visitDestination, deferPolling } = createNavigation();
  let backend = 1, displayed = 1, reads = 0;
  const poll = () => { if (!deferPolling()) displayed = backend; };
  const opened = await visitDestination(async () => {
    const page = { sequence: backend };
    if (++reads > 2) throw Error("navigation starved");
    backend++;
    poll();
    return page;
  }, () => displayed, () => true, page => {
    displayed = page.sequence;
    return true;
  });
  expect(opened).toBe(true);
  expect(displayed).toBe(2);
  poll();
  expect(displayed).toBe(3);
});

test("a direct refresh during a retry still invalidates an older destination", async () => {
  const { visitDestination, deferPolling } = createNavigation();
  let displayed = 1;
  await visitDestination(async () => {
    const page = { sequence: displayed };
    if (displayed < 3) displayed++;
    return page;
  }, () => displayed, () => true, page => {
    expect(page.sequence).toBe(3);
    return true;
  });
  expect(deferPolling()).toBe(false);
});

test("cancelled and disconnected retries cannot block another conversation", async () => {
  const { visitDestination, deferPolling } = createNavigation();
  let displayed = 1, active = true;
  const pending = visitDestination(async () => {
    if (displayed === 1) return { sequence: displayed++ };
    expect(deferPolling()).toBe(true);
    active = false;
    expect(deferPolling()).toBe(false);
    throw Error("offline");
  }, () => displayed, () => active, () => { throw Error("stale navigation"); });
  expect(await pending.catch(e => e.message)).toBe("offline");
  expect(deferPolling()).toBe(false);
});

test("one failed retry cannot resume polling under a second navigation", async () => {
  const { visitDestination, deferPolling } = createNavigation();
  let finish!: () => void;
  let sequence = 1;
  const first = visitDestination(async () => {
    if (sequence === 1) return { sequence: sequence++ };
    await new Promise<void>(resolve => { finish = resolve; });
    return null;
  }, () => sequence, () => true, () => false);
  await Promise.resolve();
  const second = visitDestination(async () => {
    if (sequence === 2) return { sequence: sequence++ };
    finish();
    await first;
    expect(deferPolling()).toBe(true);
    return { sequence };
  }, () => sequence, () => true, () => true);
  expect(await second).toBe(true);
  expect(deferPolling()).toBe(false);
});
