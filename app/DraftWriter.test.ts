import { expect, test } from "nsh/test";
import { createSimulation } from "./simulation";
import { createDraftWriter } from "./draft-writer";

test("draft writes coalesce, switches keep pending text and quit commits the latest draft", async () => {
  const client = createSimulation("会话");
  let writes = 0;
  const saved: string[] = [];
  client.flushDrafts = async () => { writes++; };
  client.flushDraftsSync = () => { saved.push(client.draft("a"), client.draft("b")); };
  const drafts = createDraftWriter(client, error => { throw Error(error); });
  for (let i = 0; i < 100; i++) drafts.save("a", String(i));
  drafts.save("b", "引用草稿");
  expect(client.draft("a")).toBe("99");
  expect(writes).toBe(0);
  await drafts.flush();
  expect(writes).toBe(1);
  drafts.save("a", "尚未写入");
  drafts.finish();
  expect(saved).toEqual(["尚未写入", "引用草稿"]);
});

test("late successful sends cannot clear newer edits, including identical text", () => {
  const client = createSimulation("会话");
  const drafts = createDraftWriter(client, error => { throw Error(error); });
  drafts.save("a", "hello");
  const done = drafts.beginSend("a");
  drafts.save("a", "");
  drafts.save("a", "hello");
  expect(done(true)).toBe(false);
  expect(client.draft("a")).toBe("hello");
  expect(drafts.beginSend("a")(false)).toBe(false);
  expect(client.draft("a")).toBe("hello");
  const next = drafts.beginSend("a");
  drafts.save("b", "other");
  expect(next(true)).toBe(true);
  expect(client.draft("a")).toBe("");
  expect(client.draft("b")).toBe("other");
  drafts.finish();
});

test("failed draft writes surface an error and retry on window close", async () => {
  const client = createSimulation("会话");
  let writes = 0;
  client.flushDrafts = async () => { if (++writes === 1) throw Error("disk full"); };
  let message = "";
  const drafts = createDraftWriter(client, error => { message = error; });
  drafts.save("a", "pending");
  await drafts.flush();
  expect(message.includes("disk full")).toBe(true);
  await drafts.flush();
  expect(writes).toBe(2);
  drafts.finish();
});
