import { expect, test } from "nsh/test";
import { slashCommands } from "./slash-commands";

test("slash matches depend on the engine and never parse paths or prose", () => {
  expect(slashCommands("/M", "pi")).toEqual(["/model"]);
  expect(slashCommands("/", "codex")).toEqual(["/model", "/permissions"]);
  expect(slashCommands("/", "custom")).toEqual(["/permissions"]);
  for (const text of ["", "/etc/hosts", "/model.txt", "https://example.org/a", "a/b", "\n/model", "/model\n", " /model", "/model x"]) {
    expect(slashCommands(text, "codex")).toEqual([]);
  }
});
