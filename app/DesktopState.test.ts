import { expect, test } from "nsh/test";
import { mergePage, withContext } from "./desktop-state";
import { createSimulation } from "./simulation";

test("paging separates the local window from remote exchanges and older context", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const row = (id: string) => ({ ...snapshot.messages[0]!, id });
  const start = { start: 1, end: 3, epoch: 7, mode: "replace", localCount: 1, reuseContext: false,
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

test("an activity change retains message objects without duplicating history", async () => {
  const snapshot = await createSimulation("会话").snapshot("");
  const initial = mergePage(null, { snapshot, start: 0, end: 2, epoch: 7, mode: "replace",
    localCount: 2, context: [], reuseContext: false });
  const next = mergePage(initial, { start: 0, end: 2, epoch: 7, mode: "append",
    localCount: 0, context: [], reuseContext: true, snapshot: { ...snapshot, activity: "读取中", messages: [] } });
  expect(next.messages === initial.messages).toBe(true);
  expect(next.activity).toBe("读取中");
});
