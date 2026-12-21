import { computed, signal } from "nsh";
import { expect, test } from "nsh/test";
import { createAttachmentPreview } from "./Media";

test("editing text keeps an attachment preview and clearing the draft removes its error", async () => {
  const draft = signal({ text: "", files: "- `/test.txt`" });
  const current = computed(() => draft());
  let calls = 0;
  const preview = createAttachmentPreview(() => current().files, async () => {
    calls++;
    throw Error("missing attachment");
  });
  await Promise.resolve();
  await Promise.resolve();
  for (let i = 0; i < 10; i++) draft.set({ ...draft(), text: String(i) });
  expect(calls).toBe(1);
  expect(preview.error().includes("missing attachment")).toBe(true);
  draft.set({ text: "", files: "" });
  expect(preview.error()).toBe("");
  expect(preview.files()).toEqual([]);
});

test("the old attachment response cannot replace the new draft", async () => {
  const source = signal("- `/first`");
  let reject = (_error: Error) => {};
  const pending = new Promise<string>((_, fail) => { reject = fail; });
  const file = { id: "new", name: "second", path: "/second", kind: "file", size: 3 };
  const preview = createAttachmentPreview(source, async text => {
    if (text.includes("first")) return pending;
    return JSON.stringify({ files: [file] });
  });
  source.set("- `/second`");
  await Promise.resolve();
  expect(preview.files()).toEqual([file]);
  reject(new Error("late failure"));
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(preview.error()).toBe("");
  expect(preview.files()).toEqual([file]);
});
