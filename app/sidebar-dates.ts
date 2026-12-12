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
  if (time === undefined) return "时间未知";
  const day = new Date(time);
  if (day.toDateString() === now.toDateString()) return "今天";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day.toDateString() === yesterday.toDateString()) return "昨天";
  const year = day.getFullYear() === now.getFullYear() ? "" : `${day.getFullYear()} 年 `;
  return `${year}${day.getMonth() + 1} 月 ${day.getDate()} 日`;
}
