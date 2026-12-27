import { expect, test } from "nsh/test";
import { taskCards, taskDeliveryIds } from "./task-cards";

const task = { id: "one", assigneeId: "worker", title: "核对清单", revision: 1 };
const message = { id: "link", role: "agent", relatedTaskId: "one" };
const file = { id: "output", name: "清单.md", path: "/stored/output", size: 20, kind: "file" };
const delivery = { ...message, role: "assistant", relatedAgentId: "worker", content: [
  { kind: "files", version: 1, agentId: "worker", data: JSON.stringify({ files: [file] }) },
] };

test("a revision keeps its original card and deduplicates delivered files", () => {
  const state = {
    selectedAgentId: "owner",
    tasks: [{ ...task, revision: 2, status: "review" }, { ...task, id: "two", status: "running" }],
    messages: [{ ...message, id: "dm", exchangeFrom: "worker" }, message, { ...message, id: "later" }, { ...message, id: "other", relatedTaskId: "two" }],
    receivedFiles: [delivery, delivery],
    attention: [{ kind: "approval", agentId: "worker", taskId: "two", id: "request", title: "确认归档" }],
  };
  const cards = taskCards(state);
  expect(cards.size).toBe(2);
  expect(cards.get("link")?.task.revision).toBe(2);
  expect(cards.get("link")?.files.length).toBe(1);
  expect(cards.get("other")?.approvals[0]?.id).toBe("request");
  expect(cards.has("later")).toBe(false);
});

test("only new deliveries for the open task invalidate its record", () => {
  const report = { ...delivery, id: "report" };
  const other = { ...delivery, id: "other", relatedTaskId: "two" };
  const privateNote = { ...delivery, id: "private", exchangeFrom: "worker" };
  const state = { messages: [message, other, privateNote], receivedFiles: [other] };
  expect(taskDeliveryIds(state, task.id)).toEqual([]);
  const requester = { ...state, receivedFiles: [other, report] };
  expect(taskDeliveryIds(requester, task.id)).toEqual(["report"]);
  expect(taskDeliveryIds({ messages: [report] }, task.id)).toEqual(["report"]);
  expect(taskDeliveryIds({ ...requester, messages: [report] }, task.id)).toEqual(["report"]);
  const more = { ...report, id: "second" };
  expect(taskDeliveryIds({ ...requester, receivedFiles: [report, more] }, task.id)).toEqual(["report", "second"]);
});
