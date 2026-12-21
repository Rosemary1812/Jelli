import { expect, test } from "nsh/test";
import { groupExchanges } from "./exchange-groups";

function row(id: string, exchangeFrom = "", exchangeTo = "", role = "assistant") {
  return { id, role, exchangeFrom, exchangeTo };
}

test("interleaved peers keep one stable link each until the next user turn", () => {
  const rows = [
    row("start", "", "", "user"), row("out", "me", "a"), row("progress"),
    row("other", "b", "me"), row("in", "a", "me"), row("again", "me", "a"),
    row("next", "", "", "user"), row("new", "a", "me"),
  ];
  const grouped = groupExchanges(rows, "me");
  expect(grouped.rows.map(m => m.id).join(",")).toBe("start,out,progress,other,next,new");
  expect(grouped.counts.get("out")).toBe(3);
  expect(grouped.counts.get("other")).toBe(1);
  expect(grouped.counts.get("new")).toBe(1);
  expect(rows.length).toBe(8);
});
