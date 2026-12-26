import { expect, test } from "nsh/test";
import { writerWait } from "./writer-wait";

test("writer probes back off, accelerate around unload, then slow down", () => {
  const tick = writerWait(500);
  const attempts: number[] = [];
  for (let second = 0; second <= 85; second++) {
    if (tick(500 + second * 1000, false).probe) attempts.push(second);
  }
  expect(attempts).toEqual([2, 4, 6, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50,
    55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 85]);
});

test("blocked probes never accumulate or overlap", () => {
  const tick = writerWait(0);
  expect(tick(2000, true).probe).toBe(false);
  expect(tick(60000, true).probe).toBe(false);
  expect(tick(61000, false).probe).toBe(true);
  expect(tick(61000, false).probe).toBe(false);
  expect(tick(62000, true).probe).toBe(false);
  expect(tick(80000, false).probe).toBe(true);
});
