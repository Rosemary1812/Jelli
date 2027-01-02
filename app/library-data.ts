import { parsePage } from "./saved-page";
import { t } from "./i18n";
import type { Jelli } from "jelli/native";
import { readFileGroup, type MediaFile } from "./media-data";
import { timestamp } from "./sidebar-dates";

export type LibraryState = Awaited<ReturnType<typeof Jelli.snapshot>>;
type Message = LibraryState["messages"][number];
type Direction = "收到" | "交付";
export type PullRequest = { url: string; title: string; repo: string; number: string };
export type LibraryItem = ({ file: MediaFile } | { pr: PullRequest }) & { direction: Direction; time?: number };

export function readPullRequest(data: string): PullRequest | null {
  try {
    const value: unknown = JSON.parse(data);
    if (!value || typeof value !== "object" || !("url" in value) || typeof value.url !== "string" ||
      !("title" in value) || typeof value.title !== "string" || !value.title.trim() || /[\x00-\x1f\x7f]/.test(value.title.trim())) return null;
    const match = /^https:\/\/github\.com\/([a-zA-Z0-9-]+)\/([a-zA-Z0-9_.-]+)\/pull\/([1-9][0-9]*)$/.exec(value.url);
    if (!match || match[2] === "." || match[2] === "..") return null;
    return { url: value.url, title: value.title.trim(), repo: match[1] + "/" + match[2], number: match[3] };
  } catch {
    return null;
  }
}

function itemKey(item: LibraryItem) {
  return "pr" in item ? item.pr.url : item.file.path;
}

export function agentFiles(state: Pick<LibraryState, "messages" | "selectedAgentId" | "receivedFiles">) {
  type Entry = { content: Message["content"][number]; page: NonNullable<ReturnType<typeof parsePage>>; time?: number };
  const pages = new Map<string, Entry>();
  const entries: LibraryItem[] = [];
  let damaged = 0;
  function collect(message: Message, owner: string, direction: Direction) {
    for (const content of message.content ?? []) {
      if (content.kind === "ui") {
        if (direction !== "交付" || content.agentId !== state.selectedAgentId || owner !== state.selectedAgentId) continue;
        const page = content.version === 1 && content.id && parsePage(content.data);
        if (!page) { damaged++; continue; }
        const previous = pages.get(content.id)?.page;
        if (!previous || page.revision > previous.revision ||
          (page.revision === previous.revision && page.submitted && !previous.submitted)) {
          pages.set(content.id, { content, page, time: timestamp(message.at) });
        }
        continue;
      }
      if ((content.kind !== "files" && content.kind !== "pull_request") || (content.agentId && content.agentId !== owner)) continue;
      if (content.version !== 1) { damaged++; continue; }
      if (content.kind === "pull_request") {
        const pr = readPullRequest(content.data);
        if (pr) entries.push({ pr, time: timestamp(message.at), direction });
        else damaged++;
        continue;
      }
      const group = readFileGroup(content.data);
      damaged += group.damaged;
      for (const file of group.files) {
        if (file.origin === "attachment") continue;
        entries.push({ file, time: timestamp(message.at), direction });
      }
    }
  }
  for (const message of state.messages) {
    // Incoming exchanges can forward original inputs. Only explicit deliveries count.
    if (message.role === "assistant") collect(message, state.selectedAgentId, "交付");
  }
  for (const delivery of state.receivedFiles ?? []) {
    collect(delivery, delivery.relatedAgentId, delivery.role === "assistant" ? "交付" : "收到");
  }
  entries.sort((a, b) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || itemKey(a).localeCompare(itemKey(b)));
  const seen = new Set<string>();
  const files = entries.filter(item => {
    const key = itemKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { files, damaged, pages: [...pages.values()].sort((a, b) => (b.time ?? 0) - (a.time ?? 0)) };
}

export function fileType(file: MediaFile) {
  const extension = file.name.includes(".") ? file.name.split(".").at(-1)?.toUpperCase() : "";
  if (extension === "MD") return "Markdown";
  if (extension === "PDF") return t("PDF 文档", "PDF document");
  const kind = extension === "SVG" ? t("图像", "Image") : { image: t("图像", "Image"), audio: t("音频", "Audio"), video: t("视频", "Video"), file: t("文件", "File") }[file.kind];
  return extension ? `${extension} ${kind}` : kind;
}

export function groupedFiles(files: LibraryItem[], now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const monday = new Date(today);
  monday.setDate(today.getDate() - (today.getDay() + 6) % 7);
  const groups = new Map<string, LibraryItem[]>();
  for (const item of files) {
    const date = item.time === undefined ? undefined : new Date(item.time);
    const label = date && date.toDateString() === today.toDateString() ? t("今天", "Today") :
      date && date >= monday && date < today ? t("本周早些时候", "Earlier this week") : t("更早", "Older");
    const items = groups.get(label) ?? [];
    items.push(item);
    groups.set(label, items);
  }
  return Array.from(groups, ([label, items]) => ({ label, items }));
}
