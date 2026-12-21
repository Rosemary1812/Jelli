import { expect, test } from "nsh/test";
import { signal } from "nsh";
import { createThreadHistory, type ThreadTarget } from "./thread-history";
import { createSimulation } from "./simulation";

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
