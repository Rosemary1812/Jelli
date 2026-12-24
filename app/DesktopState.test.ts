import { expect, test } from "nsh/test";
import { mergePage, recoverRemovedAgent, withContext } from "./desktop-state";
import { createSimulation } from "./simulation";

test("paging separates the local window from remote exchanges and older context", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const row = (id: string) => ({ ...snapshot.messages[0]!, id });
  const start = { start: 1, end: 3, epoch: 7, mode: "replace", localCount: 1, reuseExchanges: false, reuseContext: false,
    context: [row("file")], snapshot: { ...snapshot, messages: [row("b"), row("remote")] } };
  const initial = mergePage(null, start);
  const next = mergePage(initial, { ...start, mode: "append", end: 4, reuseContext: true, context: [],
    snapshot: { ...snapshot, messages: [row("c"), row("updated-remote")] } });
  expect(next.messages.map(m => m.id)).toEqual(["b", "c", "updated-remote"]);
  expect(withContext(next)?.messages.map(m => m.id)).toEqual(["file", "b", "c", "updated-remote"]);
  const older = mergePage(next, { ...start, mode: "prepend", start: 0, end: 4, context: [],
    snapshot: { ...snapshot, messages: [row("a"), row("updated-remote")] } });
  expect(older.messages.map(m => m.id)).toEqual(["a", "b", "c", "updated-remote"]);
  expect(older.history?.localCount).toBe(3);
  expect(mergePage(older, start).messages.map(m => m.id)).toEqual(["b", "remote"]);
});

test("append upgrades a file summary to its full quoted message and adds new roots", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const row = (id: string) => ({ ...snapshot.messages[0]!, id });
  const page = { start: 100, end: 200, epoch: 7, mode: "replace", localCount: 1, reuseExchanges: false, reuseContext: false,
    context: [{ ...row("file"), text: "" }, row("other")], snapshot: { ...snapshot, messages: [row("current")] } };
  const initial = mergePage(null, page);
  const appended = mergePage(initial, { ...page, mode: "append", end: 201, reuseContext: true,
    context: [{ ...row("file"), text: "附件说明" }, row("quoted")],
    snapshot: { ...snapshot, messages: [{ ...row("reply"), replyTo: "file" }] } });
  expect(appended.history?.context[0]?.text).toBe("附件说明");
  expect(initial.history?.context[0]?.text).toBe("");
  expect(withContext(appended)?.messages.map(m => m.id)).toEqual(["file", "other", "quoted", "current", "reply"]);
});

test("an activity change retains message objects without duplicating history", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const initial = mergePage(null, { snapshot, start: 0, end: 2, epoch: 7, mode: "replace",
    localCount: 2, context: [], reuseExchanges: false, reuseContext: false });
  const next = mergePage(initial, { start: 0, end: 2, epoch: 7, mode: "append",
    localCount: 0, context: [], reuseExchanges: true, reuseContext: true, snapshot: { ...snapshot, activity: "读取中", messages: [] } });
  expect(next.messages === initial.messages).toBe(true);
  expect(next.activity).toBe("读取中");
});

test("the remote suffix survives metadata, append and prepend without crossing assistants", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const row = (id: string) => ({ ...snapshot.messages[0]!, id });
  const page = { start: 5, end: 5, epoch: 7, mode: "replace", localCount: 0, context: [],
    reuseExchanges: false, reuseContext: false, snapshot: { ...snapshot, messages: [row("remote")] } };
  const initial = mergePage(null, page);
  const current = { ...page, mode: "append", reuseExchanges: true, snapshot: { ...snapshot, messages: [] } };
  const metadata = mergePage(initial, current);
  expect(metadata.messages === initial.messages).toBe(true);
  const appended = mergePage(metadata, { ...current, end: 6, localCount: 1, snapshot: { ...snapshot, messages: [row("new")] } });
  const earlier = mergePage(appended, { ...current, end: 6, start: 4, mode: "prepend", localCount: 1,
    snapshot: { ...snapshot, messages: [row("old")] } });
  expect(earlier.messages.map(m => m.id)).toEqual(["old", "new", "remote"]);
  const removed = mergePage(earlier, { ...current, end: 6, start: 4, reuseExchanges: false });
  expect(removed.messages.map(m => m.id)).toEqual(["old", "new"]);
  const switched = mergePage(earlier, { ...current, snapshot: { ...snapshot, selectedAgentId: "other", messages: [] } });
  expect(switched.messages).toEqual([]);
});

test("only a confirmed deletion in this workspace replaces the active conversation", async () => {
  const main = await createSimulation("会话").snapshot("");
  const active = { ...main, selectedAgentId: "removed" };
  const missing = new Error("Agent 不存在");
  const probe = async () => main;
  expect(await recoverRemovedAgent(active, missing, probe)).toBe(main);
  expect(await recoverRemovedAgent(main, missing, probe)).toBe(null);
  expect(await recoverRemovedAgent(active, new Error("offline"), probe)).toBe(null);
  expect(await recoverRemovedAgent(active, missing, async () => { throw Error("offline"); })).toBe(null);
  expect(await recoverRemovedAgent(active, missing, async () => ({ ...main, rosterId: "other" }))).toBe(null);
  expect(await recoverRemovedAgent(active, missing, async () => ({ ...main, sequence: main.sequence - 1 }))).toBe(null);
});
