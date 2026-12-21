import { expect, test } from "nsh/test";
import { createThreadHistory } from "./thread-history";
import { createSimulation } from "./simulation";

test("a late page from another conversation never enters the selected thread", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const row = (id: string) => ({ ...snapshot.messages[0]!, id });
  const calls: [string, number][] = [];
  let unblock = () => {};
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const history = createThreadHistory(async (agent, root, epoch, before) => {
    calls.push([agent, before]);
    if (agent === "a") await gate;
    return {start: before === 300 ? 100 : 0, messages: [row(agent + before)]};
  }, () => { throw Error("stale"); }, error => { throw Error(error); });
  history.select({agent: "a", root: "quoted", boundary: 300, epoch: 1});
  history.select({agent: "b", root: "quoted", boundary: 300, epoch: 1});
  await history.older();
  unblock();
  await Promise.resolve();
  await history.older();
  await history.older();
  expect(calls).toEqual([["a", 300], ["b", 300], ["b", 100]]);
  expect(history.page()?.messages.map(m => m.id)).toEqual(["b100", "b300"]);
  history.select(undefined);
  expect(history.page()).toBe(undefined);
});

test("a stale page requests a refresh and the next history revision starts afresh", async () => {
  let stale = 0;
  const history = createThreadHistory(async (_agent, _root, epoch) => {
    return epoch === 2 ? null : { start: 0, messages: [] };
  }, () => stale++, error => { throw Error(error); });
  history.select({agent: "a", root: "quoted", boundary: 300, epoch: 2});
  await Promise.resolve();
  expect(stale).toBe(1);
  history.select({agent: "a", root: "quoted", boundary: 300, epoch: 3});
  await Promise.resolve();
  expect(history.page()?.start).toBe(0);
});
