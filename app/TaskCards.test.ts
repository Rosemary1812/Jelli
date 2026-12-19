import { expect, test } from "nsh/test";
import { taskCards } from "./task-cards";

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
