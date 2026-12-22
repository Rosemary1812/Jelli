import { expect, test } from "nsh/test";
import { createInteraction } from "./interaction";

test("unavailable diagnostics never cancel the action or replace its exception", async () => {
  const unavailable = createInteraction(() => { throw new Error("log offline"); });
  let calls = 0;
  unavailable.press("send", () => { calls++; });
  expect(calls).toBe(1);
  const records: string[] = [];
  const observed = createInteraction((stage, detail) => records.push(stage + "/" + detail));
  const original = new Error("private input");
  let thrown: unknown;
  try { observed.press("settings", () => { throw original; }); } catch (error) { thrown = error; }
  expect(thrown === original).toBe(true);
  expect(records).toEqual(["press/settings", "throw/settings"]);
  createInteraction().press("send", () => { calls++; });
  expect(calls).toBe(2);
});
