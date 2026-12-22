import { expect, test } from "nsh/test";
import { agentMark } from "./agent-marks";
import { kernelLabels } from "./engine-labels";

test("all built-in engines have a logo in both themes", () => {
  for (const dark of [false, true]) {
    for (const kernel of Object.keys(kernelLabels)) {
      expect(!!agentMark(kernel, dark)).toBe(kernel !== "custom");
    }
    expect(agentMark("unknown", dark)).toBe(undefined);
  }
});
