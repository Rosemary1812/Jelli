import { t } from "./i18n";
import type { Personal } from "personal/native";
import { readFileGroup, type MediaFile } from "./media-data";
import { clockTime, timestamp } from "./sidebar-dates";

export type LibraryState = Awaited<ReturnType<typeof Personal.snapshot>>;
type Message = LibraryState["messages"][number];
type Direction = "收到" | "交付";
export type LibraryItem = { file: MediaFile; direction: Direction; time?: number };

export function agentFiles(state: Pick<LibraryState, "messages" | "selectedAgentId" | "receivedFiles">) {
  const entries: LibraryItem[] = [];
  let damaged = 0;
  function collect(message: Message, owner: string, direction: Direction) {
    for (const content of message.content ?? []) {
      if (content.kind !== "files" || (content.agentId && content.agentId !== owner)) continue;
      if (content.version !== 1) { damaged++; continue; }
      const group = readFileGroup(content.data);
      damaged += group.damaged;
      for (const file of group.files) {
        // Earlier file pickers saved the on-disk index as part of the display name.
        const name = message.role === "user" && file.name === file.path.split("/").at(-1)
          ? file.name.replace(/^\d+-/, "") : file.name;
        entries.push({ file: { ...file, name }, time: timestamp(message.at), direction });
      }
    }
  }
  for (const message of state.messages) {
    collect(message, state.selectedAgentId, message.role === "assistant" ? "交付" : "收到");
  }
  for (const delivery of state.receivedFiles ?? []) {
    collect(delivery, delivery.relatedAgentId, delivery.role === "assistant" ? "交付" : "收到");
  }
  entries.sort((a, b) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || a.file.path.localeCompare(b.file.path));
  const seen = new Set<string>();
  const files = entries.filter(item => {
    if (seen.has(item.file.path)) return false;
    seen.add(item.file.path);
    return true;
  });
  return { files, damaged };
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
    const label = !date ? t("时间未知", "Unknown time") : date.toDateString() === today.toDateString() ? t("今天", "Today") :
      date >= monday && date < today ? t("本周早些时候", "Earlier this week") : t(`${date.getFullYear()} 年 ${date.getMonth() + 1} 月`, `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`);
    const items = groups.get(label) ?? [];
    items.push(item);
    groups.set(label, items);
  }
  return Array.from(groups, ([label, items]) => ({ label, items }));
}

export function fileDate(time: number | undefined, today: boolean) {
  if (time === undefined) return "";
  if (today) return clockTime(time);
  const d = new Date(time);
  return t(`${d.getMonth() + 1} 月 ${d.getDate()} 日`, `${d.getMonth() + 1}/${d.getDate()}`);
}
