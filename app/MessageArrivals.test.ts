import { expect, test } from "nsh/test";
import { appendedTail, createMessageArrivals } from "./message-arrivals";

const live = { older: false, reducedMotion: false };
const row = (id: string, text = "Hello", replyTo = "") => ({ id, text, replyTo });
const page = (...messages: ReturnType<typeof row>[]) => ({ selectedAgentId: "a", messages });

test("first visible content starts an arrival once, even after a long empty stream", () => {
  let clock = 0;
  const arrivals = createMessageArrivals(() => clock);
  const empty = page(row("a", "")), first = page(row("a", "H"));
  arrivals.update(page(), empty, live);
  expect(arrivals.take("a")).toBe(false);
  clock += 1500;
  arrivals.update(empty, first, live);
  expect(arrivals.take("a")).toBe(true);
  expect(arrivals.take("a")).toBe(false);
  arrivals.update(first, page(row("a")), live);
  expect(arrivals.take("a")).toBe(false);
});

test("image-only, captioned and consecutive sends survive a poll before mounting without extending the deadline", () => {
  let clock = 0;
  const arrivals = createMessageArrivals(() => clock);
  const photo = { ...row("photo", ""), content: [{ kind: "files" }] };
  const first = page(photo, { ...photo, id: "caption", text: "Hi" }, row("late"));
  arrivals.update(page(), first, live);
  clock += 300;
  arrivals.update(first, page(...first.messages, row("next")), live);
  expect(arrivals.take("photo")).toBe(true);
  expect(arrivals.take("caption")).toBe(true);
  clock += 50;
  expect(arrivals.take("late")).toBe(false);
  expect(arrivals.take("next")).toBe(true);
});

test("initial load, agent switch, history, reduced motion and closed threads never replay", () => {
  const arrivals = createMessageArrivals();
  const history = page(row("old"));
  arrivals.update(null, history, live);
  expect(arrivals.take("old")).toBe(false);
  for (const options of [{ ...live, older: true }, { ...live, reducedMotion: true }, live]) {
    arrivals.update(page(), history, live);
    arrivals.update(history, { ...page(row("new")), selectedAgentId: options === live ? "b" : "a" }, options);
    expect(arrivals.take("old")).toBe(false);
    expect(arrivals.take("new")).toBe(false);
  }
  arrivals.update(page(), page(row("open", "Yes", "x"), row("closed", "No", "y")), { ...live, replyTo: "x" });
  expect(arrivals.take("open")).toBe(true);
  expect(arrivals.take("closed")).toBe(false);
});

test("only a visible tail append requests one native scroll", () => {
  const old = row("old"), a = row("a"), b = row("b");
  expect(appendedTail([], [old])).toBe(false);
  expect(appendedTail([old], [old, a, b])).toBe(true);
  expect(appendedTail([old], [old, row("a", "")])).toBe(false);
  expect(appendedTail([old, a], [old, row("a", "more")])).toBe(false);
  expect(appendedTail([old, a], [old])).toBe(false);
  expect(appendedTail([a], [old, a])).toBe(false);
  expect(appendedTail([a], [a, { ...row("photo", ""), content: [{}] }])).toBe(true);
});
