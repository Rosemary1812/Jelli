import { expect, test } from "nsh/test";
import { activityGroups } from "./activity-data";
import { clockTime, dayLabel, timestamp } from "./sidebar-dates";

test("group by local day and prioritize pending approvals across dates", () => {
  const now = new Date(2026, 11, 11, 11);
  const yesterday = new Date(2026, 11, 10, 9, 5);
  const groups = activityGroups({
    tasks: [
      { id: "done", status: "completed", title: "交付文档" },
      { id: "ask", status: "running", title: "写入工作区" },
      { id: "legacy", status: "failed", title: "旧记录" },
    ],
    messages: [
      { relatedTaskId: "done", at: yesterday.toISOString(), status: "sent" },
      { relatedTaskId: "done", at: String(now.getTime() / 1000), status: "sent" },
      { relatedTaskId: "ask", at: yesterday.toISOString(), status: "sent" },
      { relatedTaskId: "", at: now.toISOString(), status: "sending" },
    ],
    approvals: [
      { id: "first", taskId: "ask", status: "pending", detail: "写入文件", method: "write" },
      { id: "expired", taskId: "done", status: "expired", detail: "已过期", method: "write" },
      { id: "chat", taskId: "", status: "pending", detail: "打开文档\n路径", method: "open" },
    ],
  }, now);
  expect(groups.map(g => g.heading)).toEqual(["待确认 · 今天", "待确认 · 昨天", "今天", "时间未知"]);
  const rows = groups.flatMap(g => g.entries);
  expect(rows.map(r => [r.kind, r.id, r.status])).toEqual([
    ["approval", "chat", "approval"], ["task", "ask", "approval"],
    ["task", "done", "completed"], ["task", "legacy", "failed"],
  ]);
  expect(rows[0].title).toBe("打开文档");
  expect(rows[1].time).toBe(yesterday.getTime());
  expect(rows[2].time).toBe(now.getTime());
  expect(rows[3].time).toBe(undefined);
  expect(timestamp(String(yesterday.getTime()))).toBe(yesterday.getTime());
  expect(clockTime(yesterday.getTime())).toBe("09:05");
  expect(dayLabel(timestamp("invalid"), now)).toBe("时间未知");
  expect(activityGroups({ tasks: [], messages: [], approvals: [] }, now)).toEqual([]);
});
