import { expect, test } from "nsh/test";
import { signal } from "nsh";
import { createThreadHistory, useThreadList, type ThreadTarget } from "./thread-history";
import { createSimulation } from "./simulation";

test("crossing the thread list threshold preserves the scrolled viewport until following resumes", () => {
  const short = useThreadList(24, true);
  expect(short).toBe(false);
  const reading = useThreadList(25, false, short);
  expect(reading).toBe(false);
  expect(useThreadList(26, false, reading)).toBe(false);
  const reopened = useThreadList(26, true, reading);
  expect(reopened).toBe(true);
  expect(useThreadList(24, false, reopened)).toBe(true);
  expect(useThreadList(24, true, reopened)).toBe(false);
});

test("more history stays reachable when a page arrives during a scroll", () => {
  const pending = useThreadList(24, true, undefined, true);
  expect(pending).toBe(true);
  expect(useThreadList(123, false, pending, true)).toBe(true);
  expect(useThreadList(23, false, false, false)).toBe(false);
});

test("a late page from another conversation never enters the selected thread", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const row = (id: string) => ({ ...snapshot.messages[0]!, id });
  const calls: [string, number][] = [];
  let unblock = () => {};
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const target = signal<ThreadTarget | undefined>(undefined);
  const history = createThreadHistory(target, async (agent, root, epoch, before) => {
    calls.push([agent, before]);
    if (agent === "a") await gate;
    return {start: before === 300 ? 100 : 0, messages: [row(agent + before)]};
  }, () => { throw Error("stale"); }, error => { throw Error(error); });
  target.set({agent: "a", root: "quoted", boundary: 300, epoch: 1});
  target.set({agent: "b", root: "quoted", boundary: 300, epoch: 1});
  await history.older();
  unblock();
  await Promise.resolve();
  await history.older();
  await history.older();
  expect(calls).toEqual([["a", 300], ["b", 300], ["b", 100]]);
  expect(history.page()?.messages.map(m => m.id)).toEqual(["b100", "b300"]);
  target.set(undefined);
  expect(history.page()).toBe(undefined);
});

test("a stale page requests a refresh and the next history revision starts afresh", async () => {
  let stale = 0;
  const target = signal<ThreadTarget | undefined>(undefined);
  const history = createThreadHistory(target, async (_agent, _root, epoch) => {
    return epoch === 2 ? null : { start: 0, messages: [] };
  }, () => stale++, error => { throw Error(error); });
  target.set({agent: "a", root: "quoted", boundary: 300, epoch: 2});
  await Promise.resolve();
  expect(stale).toBe(1);
  target.set({agent: "a", root: "quoted", boundary: 300, epoch: 3});
  await Promise.resolve();
  expect(history.page()?.start).toBe(0);
});

test("a long thread defers older rows until the first scroll and keeps them across updates", async () => {
  const target = signal<ThreadTarget>({ agent: "a", root: "quoted", epoch: 1, boundary: 300, lazy: true });
  const calls: number[] = [];
  const history = createThreadHistory(target, async (_agent, _root, _epoch, before) => {
    calls.push(before);
    return { start: before === 300 ? 200 : 0, messages: [] };
  }, () => { throw Error("stale"); }, error => { throw Error(error); });
  await Promise.resolve();
  expect(calls).toEqual([]);
  await Promise.all([history.older(), history.older()]);
  expect(calls).toEqual([300]);
  target.set({ ...target() });
  expect(history.page()?.start).toBe(200);
  await history.older();
  await history.older();
  expect(calls).toEqual([300, 200]);
});

test("an epoch change restores every expanded page together using fresh cursors", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const row = (id: string) => ({ ...snapshot.messages[0]!, id });
  const target = signal<ThreadTarget>({ agent: "a", root: "quoted", epoch: 1, boundary: 300, lazy: true });
  const calls: number[] = [];
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const history = createThreadHistory(target, async (_agent, _root, epoch, before) => {
    calls.push(before);
    if (before === 190) await gate;
    return { start: before === 300 ? (epoch === 1 ? 200 : 190) : 0, messages: [row(epoch + ":" + before)] };
  }, () => { throw Error("stale"); }, error => { throw Error(error); });
  await history.older();
  await history.older();
  const previous = history.page();
  target.set({ ...target(), epoch: 2 });
  await Promise.resolve();
  expect(history.page()).toBe(previous);
  expect(calls).toEqual([300, 200, 300, 190]);
  release();
  await gate;
  await Promise.resolve();
  expect(history.page()?.messages.map(m => m.id)).toEqual(["2:190", "2:300"]);
  expect(history.page()?.start).toBe(0);
});

test("an epoch change keeps an outstanding scroll but a different range cancels restoration", async () => {
  const target = signal<ThreadTarget>({ agent: "a", root: "quoted", epoch: 1, boundary: 300, lazy: true });
  const calls: number[] = [];
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const history = createThreadHistory(target, async (_agent, _root, epoch) => {
    calls.push(epoch);
    if (epoch !== 2) await gate;
    return { start: 100, messages: [] };
  }, () => { throw Error("stale"); }, error => { throw Error(error); });
  const first = history.older();
  target.set({ ...target(), epoch: 2 });
  await Promise.resolve();
  expect(history.page()?.start).toBe(100);
  target.set({ ...target(), epoch: 3 });
  target.set({ ...target(), boundary: 200 });
  expect(history.page()).toBe(undefined);
  release();
  await first;
  await Promise.resolve();
  expect(history.page()).toBe(undefined);
  expect(calls).toEqual([1, 2, 3]);
});

test("an invalid restoration cursor requests one refresh without dropping the old page or looping", async () => {
  const target = signal<ThreadTarget>({ agent: "a", root: "quoted", epoch: 1, boundary: 300, lazy: true });
  let calls = 0, stale = 0;
  const history = createThreadHistory(target, async (_agent, _root, epoch, before) => {
    calls++;
    return { start: epoch === 2 ? before : 100, messages: [] };
  }, () => { stale++; target.set({ ...target() }); }, error => { throw Error(error); });
  await history.older();
  const previous = history.page();
  target.set({ ...target(), epoch: 2 });
  await Promise.resolve();
  await Promise.resolve();
  expect(history.page()).toBe(previous);
  expect(stale).toBe(1);
  expect(calls).toBe(2);
});
