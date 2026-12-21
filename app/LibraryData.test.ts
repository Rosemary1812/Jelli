import { language } from "./i18n";
import { expect, test } from "nsh/test";
import { agentFiles, groupedFiles, type LibraryState } from "./library-data";

test("only agent outputs and delegated deliveries belong in the library", () => {
  language.set("zh-CN");
  const now = new Date(2026, 11, 11, 12);
  const earlier = new Date(2026, 11, 9, 13);
  const file = { name: "0-简报.md", path: "/attachments/group/0-简报.md", kind: "file", id: "1", size: 5 };
  const report = { ...file, name: "report.pdf", path: "/presentations/1-report.pdf" };
  const message: LibraryState["messages"][number] = {
    id: "1", role: "user", at: earlier.toISOString(), status: "sent", relatedAgentId: "", relatedTaskId: "", statusDetail: "", replyTo: "", text: "", editedAt: "", editHistory: [], exchangeFrom: "", exchangeTo: "", agentProse: false,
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
  expect(source.files.map(item => [item.file.name, item.direction])).toEqual([["report.pdf", "收到"], ["简报.md", "交付"]]);
  expect(groupedFiles(source.files, now).map(g => g.label)).toEqual(["今天", "本周早些时候"]);
  expect(groupedFiles(source.files, new Date(2027, 0, 1)).map(g => g.label)).toEqual(["2026 年 12 月"]);
});
