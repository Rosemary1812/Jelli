import { expect, test } from "nsh/test";
import progress from "./task-progress.json";
import { language } from "./i18n";
import { taskCards, taskDeliveryIds, taskRecordSummary } from "./task-cards";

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

test("task records translate system errors but keep replies and reviews verbatim", () => {
  const original = language();
  const stopped = { result: "", error: "执行已停止", review: "" };
  try {
    language.set("en");
    expect(taskRecordSummary(stopped, []).outcome).toBe("Execution stopped");
    expect(taskRecordSummary({ ...stopped, error: "事项已取消" }, []).outcome).toBe("Task cancelled");
    expect(taskRecordSummary({ ...stopped, error: "engine error" }, []).outcome).toBe("engine error");
    expect(taskRecordSummary({ ...stopped, result: "执行已停止" }, []).outcome).toBe("执行已停止");
    expect(taskRecordSummary({ ...stopped, review: "核对记录\n执行已停止" },
      [{ role: "assistant", text: "执行已停止" }]).review).toBe("核对记录");
    language.set("zh-CN");
    expect(taskRecordSummary(stopped, []).outcome).toBe("执行已停止");
  } finally {
    language.set(original);
  }
});

test("surface the reason before the closing note and retain legacy history", () => {
  const result = progress.updates.join("\n\n");
  const task = { result, review: "需确认\n" + result, error: "" };
  const summary = taskRecordSummary(task, []);
  expect(summary.outcome).toBe(progress.updates.slice(-2).join("\n\n"));
  const replies = progress.updates.map(text => ({ role: "assistant", text }));
  expect(taskRecordSummary({ ...task, result: progress.updates.join("\n") }, replies).outcome).toBe(summary.outcome);
  expect(summary.fullText).toBe(result);
  expect(summary.review).toBe("需确认");
  expect(taskRecordSummary(task, [{ role: "assistant", text: result }]).fullText).toBe(result);
});

test("prefer the last complete reply and keep separate errors ahead of progress", () => {
  const last = "Result\n\nDetails\n\nNext steps";
  const replies = ["Waiting", last].map(text => ({ role: "assistant", text }));
  const task = { result: "Waiting\n" + last, error: "engine error", review: "" };
  expect(taskRecordSummary(task, replies).outcome).toBe("engine error\n\n" + last);
  expect(taskRecordSummary({ ...task, result: "", error: "" }, replies).outcome).toBe("");
});

test("keep short failures intact and surface the outcome after a progress heading", () => {
  const task = { result: "配置未成功。用户未授权。\n未重复创建。\n未操作任何 PR。", review: "", error: "" };
  expect(taskRecordSummary(task, []).outcome).toBe(task.result);
  const result = "## 进度\n" + progress.updates.join("\n\n");
  expect(taskRecordSummary({ ...task, result }, []).outcome).toBe(progress.updates.slice(-2).join("\n\n"));
});

test("inline task files stay on their message without a second card copy", () => {
  const photo = { ...file, id: "photo", name: "chart.png", kind: "image", path: "/stored/chart.png" };
  const group = delivery.content[0];
  const cards = taskCards({
    selectedAgentId: "worker", tasks: [{ ...task, status: "completed" }], attention: [],
    messages: [message, { ...delivery, id: "inline" }],
    receivedFiles: [{ ...delivery, content: [{ ...group, data: JSON.stringify({ files: [file, photo] }) }] }],
  });
  expect(cards.get("link")?.files).toEqual([photo]);
});
