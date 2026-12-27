import { language } from "./i18n";
import { expect, test } from "nsh/test";
import { agentFiles, groupedFiles, readPullRequest, type LibraryState } from "./library-data";

test("only agent outputs and delegated deliveries belong in the library", () => {
  language.set("zh-CN");
  const now = new Date(2026, 11, 11, 12);
  const earlier = new Date(2026, 11, 9, 13);
  const file = { name: "0-简报.md", path: "/attachments/group/0-简报.md", kind: "file", id: "1", size: 5 };
  const report = { ...file, name: "report.pdf", path: "/presentations/1-report.pdf" };
  const message: LibraryState["messages"][number] = {
    id: "1", role: "user", at: earlier.toISOString(), status: "sent", relatedAgentId: "", relatedTaskId: "", statusDetail: "", replyTo: "", text: "", editedAt: "", editHistory: [], exchangeFrom: "", exchangeTo: "", agentProse: false, agentCreated: false,
    content: [{ id: "p", agentId: "", session: "", kind: "files", version: 1, data: JSON.stringify({ files: [file, { name: "bad" }] }) }],
  };
  const worker = { ...message.content[0], agentId: "worker", data: JSON.stringify({ files: [report] }) };
  const result = { ...file, name: "简报.md", path: "/presentations/brief.md" };
  const original = { ...file, path: "/presentations/copy.md", origin: "attachment" };
  const output = { ...message.content[0], data: JSON.stringify({ files: [original, result, { name: "bad" }] }) };
  const source = agentFiles({
    selectedAgentId: "owner",
    messages: [
      message,
      { ...message, role: "agent", exchangeFrom: "worker", exchangeTo: "owner" },
      { ...message, role: "assistant", content: [worker, output] },
    ],
    receivedFiles: [{ ...message, relatedAgentId: "worker", role: "agent", at: now.toISOString(), content: [worker] }],
  });
  expect(source.damaged).toBe(1);
  expect(source.files.map(item => ["file" in item ? item.file.name : "", item.direction])).toEqual([["report.pdf", "收到"], ["简报.md", "交付"]]);
  expect(groupedFiles(source.files, now).map(g => g.label)).toEqual(["今天", "本周早些时候"]);
  expect(groupedFiles(source.files, new Date(2027, 0, 1)).map(g => g.label)).toEqual(["更早"]);
});

test("only explicit PR deliveries are indexed and the latest title wins", () => {
  const url = "https://github.com/owner/demo.app/pull/123";
  const pr = { id: "pr", agentId: "owner", session: "", kind: "pull_request", version: 1, data: JSON.stringify({ url, title: "Initial" }) };
  const message: LibraryState["messages"][number] = {
    id: "1", role: "assistant", at: "100", status: "sent", relatedAgentId: "", relatedTaskId: "", statusDetail: "", replyTo: "", text: url, editedAt: "", editHistory: [], exchangeFrom: "", exchangeTo: "", agentProse: false, agentCreated: false,
    content: [pr],
  };
  const worker = { ...pr, agentId: "worker", data: JSON.stringify({ url, title: "Final" }) };
  const source = agentFiles({
    selectedAgentId: "owner",
    messages: [
      message,
      { ...message, role: "user", at: "500", content: [pr] },
      { ...message, at: "400", content: [worker, { ...pr, version: 2 }, { ...pr, data: "{" }] },
      { ...message, at: "300", text: "https://github.com/owner/demo.app/pull/456", content: [] },
    ],
    receivedFiles: [{ ...message, relatedAgentId: "worker", role: "agent", at: "200", content: [worker] }],
  });
  expect(source.damaged).toBe(2);
  expect(source.files).toEqual([{ pr: { url, title: "Final", repo: "owner/demo.app", number: "123" }, time: 200000, direction: "收到" }]);
});

test("PR links must point directly to a numbered GitHub pull request", () => {
  for (const url of [
    "http://github.com/org/repo/pull/1", "https://github.com.evil.org/org/repo/pull/1",
    "https://github.com/org/../pull/1", "https://github.com/org/repo/pull/0",
    "https://github.com/org/repo/pull/01", "https://github.com/org/repo/pull/1?next=example",
    "https://github.com/org/repo/issues/1", "https://github.com/org/repo/pull/1/files",
  ]) expect(readPullRequest(JSON.stringify({ url, title: "Example" }))).toBe(null);
});
