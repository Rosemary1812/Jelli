import { t } from "./i18n";
/** The daemon records epoch seconds. Imported histories also contain ISO dates. */
export function timestamp(value: string): number | undefined {
  const raw = value.trim();
  if (!raw) return undefined;
  const number = Number(raw);
  const ms = /^\d+$/.test(raw)
    ? (raw.length > 10 ? number : number * 1000)
    : Date.parse(raw);
  return Number.isFinite(new Date(ms).getTime()) ? ms : undefined;
}

export function clockTime(time: number): string {
  const date = new Date(time);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function dayLabel(time: number | undefined, now = new Date()): string {
  if (time === undefined) return t("时间未知", "Unknown time");
  const day = new Date(time);
  if (day.toDateString() === now.toDateString()) return t("今天", "Today");
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day.toDateString() === yesterday.toDateString()) return t("昨天", "Yesterday");
  const year = day.getFullYear() === now.getFullYear() ? "" : `${day.getFullYear()} 年 `;
  const month = day.getMonth() + 1;
  return t(`${year}${month} 月 ${day.getDate()} 日`, `${month}/${day.getDate()}${year ? `/${day.getFullYear()}` : ""}`);
}
