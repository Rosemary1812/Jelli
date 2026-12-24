import { expect, test } from "nsh/test";
import { editEnd, insertSkill, matchingSkills, skillQuery } from "./slash-commands";

const tide = { name: "tide-chart", description: "沿岸潮汐观测", reference: "$tide-chart" };
test("only actual skills match by name or description, never parse a path or URL", () => {
  for (const text of ["", "/etc/hosts", "//server", "/notes.md", "https://example.org/a", "a/b", " /tide", "/tide ", "/x\n"]) {
    expect(skillQuery(text)).toBe(undefined);
  }
  expect(matchingSkills("/", [])).toEqual([]);
  expect(matchingSkills("/model", [tide])).toEqual([]);
  expect(matchingSkills("/CHART", [tide])).toEqual([tide]);
  expect(matchingSkills("/潮汐", [tide])).toEqual([tide]);
  expect(matchingSkills("请检查\n/tide", [tide])).toEqual([tide]);
  expect(insertSkill("请检查\n/tide", tide)).toBe("请检查\n$tide-chart ");
  const before = "开头\n/tid\n结尾", after = "开头\n/tide\n结尾", end = editEnd(before, after);
  expect(matchingSkills(after, [tide], end)).toEqual([tide]);
  expect(insertSkill(after, tide, end)).toBe("开头\n$tide-chart \n结尾");
  expect(editEnd("/ti", "/tii")).toBe(4);
});
