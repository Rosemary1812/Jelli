import { expect, test } from "nsh/test";
import { taskSources } from "./task-sources";

const tasks = ["A", "B"].map(id => ({ id, title: "同名事项" }));
const row = (id: string, relatedTaskId = "", role = "assistant") => ({ id, role, relatedTaskId, exchangeFrom: "" });

test("visible runs group by exact task, including multipart replies to older reports", () => {
  const history = [row("turn", "A", "agent"), row("turn2", "B", "agent")];
  const rows = [row("reply:turn"), row("reply:part:one:turn"), row("reply:turn2"), row("b", "B"), row("a", "A")];
  const labels = taskSources(rows, history, tasks, new Map());
  expect([...labels.keys()]).toEqual(["reply:turn", "reply:turn2", "a"]);
  expect([...labels.values()].map(task => task.id)).toEqual(["A", "B", "A"]);
});

test("cards, users, private messages, missing records and ordinary replies break runs without gaining labels", () => {
  const rows = [row("card", "A"), row("a", "A"), row("plain"), row("b", "A"), row("user", "B", "user"),
    row("reply:user"), row("reply:missing"), row("deleted", "C"), { ...row("private", "A"), exchangeFrom: "peer" },
    row("c", "A"), row("blank", "D")];
  const labels = taskSources(rows, rows, [...tasks, { id: "D", title: " " }], new Map([["card", true]]));
  expect([...labels.keys()]).toEqual(["a", "b", "c"]);
});
