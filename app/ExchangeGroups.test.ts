import { expect, test } from "nsh/test";
import { exchangeTimeline, groupExchanges } from "./exchange-groups";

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

test("a remote message before an unloaded user turn cannot absorb a new exchange", () => {
  const old = row("1", "me", "a"), user = row("2", "", "", "user"), recent = row("3", "a", "me");
  const current = exchangeTimeline([recent, old], 1, m => Number(m.id));
  expect(current.all).toEqual([old, recent]);
  expect(groupExchanges(current.page, "me").counts.get("3")).toBe(1);
  const full = exchangeTimeline([user, recent, old], 0, m => Number(m.id));
  expect(groupExchanges(full.page, "me").rows).toEqual([old, user, recent]);
  expect(exchangeTimeline([old], 0, () => 1).page).toEqual([old]);
});

test("a prepend or delayed remote message preserves the original link for returning from history", () => {
  const first = row("1", "me", "a"), middle = row("2", "a", "me"), latest = row("3", "me", "a");
  const partial = exchangeTimeline([middle, first, latest], 1, m => Number(m.id));
  const group = groupExchanges(partial.page, "me");
  expect(group.rows).toEqual([middle]);
  expect(group.counts.get("2")).toBe(2);
  expect(group.indexOf("3")).toBe(0);
  const earlier = row("0", "", "", "user");
  const complete = exchangeTimeline([earlier, middle, first, latest], 2, m => Number(m.id));
  const updated = groupExchanges(complete.page, "me");
  expect(updated.rows).toEqual([earlier, first]);
  expect(updated.indexOf("2")).toBe(1);
  expect(updated.indexOf("missing")).toBe(-1);
  expect(updated.counts.get("1")).toBe(3);
});

test("timestamp ties preserve local order and put the remote suffix after the user boundary", () => {
  const rows = [row("a", "me", "x"), row("u", "", "", "user"), row("b", "x", "me"), row("c", "me", "x")];
  const page = exchangeTimeline(rows, 3, () => 1).page;
  expect(page).toEqual(rows);
  const grouped = groupExchanges(page, "me");
  expect(grouped.rows).toEqual(rows.slice(0, 3));
  expect(grouped.counts.get("b")).toBe(2);
});
