import { language } from "./i18n";
import { expect, test } from "nsh/test";
import { clockTime, dayLabel, timestamp } from "./sidebar-dates";

test("format local dates and handle missing dates", () => {
  language.set("zh-CN");
  const now = new Date(2026, 11, 11, 11);
  const yesterday = new Date(2026, 11, 10, 9, 5);
  expect(timestamp(String(yesterday.getTime()))).toBe(yesterday.getTime());
  expect(clockTime(yesterday.getTime())).toBe("09:05");
  expect(dayLabel(timestamp("invalid"), now)).toBe("时间未知");
});
