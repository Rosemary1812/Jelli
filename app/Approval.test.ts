import { expect, test } from "nsh/test";
import { allowsOnce, commandDetails, createApprovalQueue } from "./approval";

test("one visible request stays in front across refreshes and concurrent arrivals", () => {
  const update = createApprovalQueue();
  const [a, b, c] = ["a", "b", "c"].map(id => ({ id, detail: id }));
  expect(update([a, b])).toEqual({ first: a, current: 1, total: 2 });
  expect(update([c, b, a])).toEqual({ first: a, current: 1, total: 3 });
  expect(update([c, b])).toEqual({ first: b, current: 2, total: 3 });
  expect(update([c, b])).toEqual({ first: b, current: 2, total: 3 });
  expect(update([c])).toEqual({ first: c, current: 3, total: 3 });
  expect(update([]).total).toBe(0);
  expect(update([a])).toEqual({ first: a, current: 1, total: 1 });
});

test("show commands verbatim and preserve unknown or extended requests in full", () => {
  const parse = (params: object) => commandDetails({ id: "one", method: "confirm",
    detail: "item/commandExecution/requestApproval\n" + JSON.stringify(params) });
  const command = "git status\ngit diff --stat";
  expect(parse({ command, reason: "Inspect changes", cwd: "/tmp" })).toEqual({
    command, context: "Inspect changes\n/tmp", host: "", environment: "",
  });
  expect(parse({ networkApprovalContext: { host: "example.org" } })?.host).toBe("example.org");
  const network = parse({ command, environmentId: "production", networkApprovalContext: { host: "example.org", protocol: "https" } });
  expect(network?.environment).toBe("production");
  expect(network?.host).toBe("https://example.org");
  expect(parse({ command, additionalPermissions: { network: true } })).toBe(null);
  expect(parse({ command, kind: "permissions" })).toBe(null);
  expect(parse({ command: "" })).toBe(null);
  expect(commandDetails({ id: "two", method: "confirm", detail: "item/commandExecution/requestApproval\n{" })).toBe(null);
});

test("allow once follows this request, independently of session approval", () => {
  const request = { id: "one", method: "confirm", detail: "" };
  expect(allowsOnce({ ...request, options: ["decline", "cancel"] })).toBe(false);
  expect(allowsOnce({ ...request, options: ["acceptForSession", "decline"] })).toBe(false);
  expect(allowsOnce({ ...request, options: ["accept", "decline"] })).toBe(true);
  expect(allowsOnce({ ...request, options: [] })).toBe(true);
  expect(allowsOnce({ ...request, method: "task_question", options: ["A", "B"] })).toBe(true);
});
