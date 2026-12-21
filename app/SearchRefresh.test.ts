import { expect, test } from "nsh/test";
import { scheduleSearch } from "./search-refresh";

function clock() {
  let pending: (() => Promise<void>) | undefined;
  const delays: number[] = [];
  function schedule(ms: number, run: () => Promise<void>) {
    if (pending) throw Error("multiple timers");
    delays.push(ms);
    pending = run;
    return () => { pending = undefined; };
  }
  function fire() {
    const run = pending;
    if (!run) throw Error("no timer");
    pending = undefined;
    return run();
  }
  return { delays, schedule, fire, idle: () => !pending };
}

test("revision bursts cannot starve a search or discard the response already in flight", async () => {
  const timer = clock(), shown: number[] = [];
  let revision = 1;
  const search = scheduleSearch(async () => revision, n => shown.push(n), e => { throw e; }, timer.schedule);
  search.refresh();
  const first = timer.fire();
  for (let i = 0; i < 20; i++) { revision++; search.refresh(); }
  await first;
  expect(shown).toEqual([1]);
  search.refresh();
  expect(timer.delays).toEqual([60, 250]);
  await timer.fire();
  expect(shown).toEqual([1, 21]);
  expect(timer.idle()).toBe(true);
});

test("new input cancels the debounce and ignores old results, even after reopening", async () => {
  const timer = clock(), shown: string[] = [];
  const start = (query: string) => scheduleSearch(async () => query, q => shown.push(q), e => { throw e; }, timer.schedule);
  start("s").stop();
  expect(timer.idle()).toBe(true);
  const old = start("se");
  const request = timer.fire();
  old.refresh();
  old.stop();
  start("sea");
  await request;
  await timer.fire();
  expect(shown).toEqual(["sea"]);
  expect(timer.delays).toEqual([60, 60, 60]);
  expect(timer.idle()).toBe(true);
});

test("closing search suppresses both errors and queued refreshes", async () => {
  const timer = clock();
  let failed = false;
  const search = scheduleSearch(async () => { throw Error("late error"); }, () => {}, () => { failed = true; }, timer.schedule);
  const pending = timer.fire();
  search.refresh();
  search.stop();
  await pending;
  expect(failed).toBe(false);
  expect(timer.idle()).toBe(true);
});
