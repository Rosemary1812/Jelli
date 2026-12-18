import { expect, test } from "nsh/test";
import { filterEvents, taskTree } from "./debug-data";

test("task tree orders children, retaining orphaned and cyclic tasks once", () => {
  const nodes = taskTree([
    { id: "child", parentId: "root" }, { id: "x", parentId: "y" }, { id: "y", parentId: "x" },
    { id: "root", parentId: "outside" },
  ]);
  expect(nodes.map(node => node.task.id + node.depth).join(",")).toBe("root0,child1,x0,y1");
});

test("monitor filters by agent names and task IDs without reordering the recording", () => {
  const base = { id: 1, at: "", kind: "task", status: "queued", from: "a", to: "b", taskId: "T1", detail: "" };
  const events = [base, { ...base, id: 2, kind: "tool", status: "failed", to: "" }];
  const name = (id: string) => id === "b" ? "小白" : id;
  expect(filterEvents(events, "通信", "小白", name).length).toBe(1);
  expect(filterEvents(events, "工具", "t1", name)[0]?.id).toBe(2);
  expect(filterEvents(events, "异常", "", name).length).toBe(1);
  expect(filterEvents(events, "时间线", "", name)[0]?.id).toBe(2);
  expect(events[0].id).toBe(1);
});
