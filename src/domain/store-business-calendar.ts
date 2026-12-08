// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

export const storeCalendarDateSchema = z.iso.date().refine((date) => date >= "0001-01-01" && date <= "9999-12-31",
  "지원하는 달력 날짜를 확인해 주세요.");
export const storeBusinessWeekdaysSchema = z.array(z.number().int().min(0).max(6)).min(1).max(7)
  .refine((days) => days.every((day, index) => index === 0 || days[index - 1] < day),
    "영업요일은 하나 이상, 중복 없이 일요일부터 순서대로 지정해 주세요.");
export const storeClosureDatesSchema = z.array(storeCalendarDateSchema).max(366)
  .refine((dates) => dates.every((date, index) => index === 0 || dates[index - 1] < date),
    "휴무일은 중복 없이 날짜순으로 지정해 주세요.");
export const updateStoreBusinessCalendarSchema = z.object({
  expectedRevision: z.number().int().min(0).max(2_147_483_646),
  businessWeekdays: storeBusinessWeekdaysSchema,
  closureDates: storeClosureDatesSchema,
}).strict();
export const storeBusinessCalendarSchema = z.object({
  revision: z.number().int().min(0).max(2_147_483_647),
  source: z.enum(["CONFIGURED", "LEGACY_FALLBACK"]),
  businessWeekdays: storeBusinessWeekdaysSchema,
  closureDates: storeClosureDatesSchema,
}).strict().superRefine((calendar, context) => {
  if (calendar.source === "CONFIGURED" ? calendar.revision > 0
    : calendar.revision === 0 && JSON.stringify(calendar.businessWeekdays) === "[1,2,3,4,5]" && calendar.closureDates.length === 0) return;
  context.addIssue({ code: "custom", message: "저장된 달력과 호환 계산의 출처를 확인해 주세요." });
});
export type StoreBusinessCalendar = z.infer<typeof storeBusinessCalendarSchema>;
export type UpdateStoreBusinessCalendar = z.infer<typeof updateStoreBusinessCalendarSchema>;
export const storeBusinessCalendarResponseSchema = z.object({ calendar: storeBusinessCalendarSchema }).strict();

/** A visible legacy calculation, never an inferred or automatically saved store setting. */
export function legacyBusinessCalendar(): StoreBusinessCalendar {
  return { revision: 0, source: "LEGACY_FALLBACK", businessWeekdays: [1, 2, 3, 4, 5], closureDates: [] };
}

export function getSeoulDateKey(now: Date = new Date()): string {
  if (!Number.isFinite(now.getTime())) throw new Error("접수 기준 시각을 확인해 주세요.");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const part = (kind: Intl.DateTimeFormatPartTypes) => parts.find((value) => value.type === kind)?.value;
  return storeCalendarDateSchema.parse(`${part("year")?.padStart(4, "0")}-${part("month")}-${part("day")}`);
}

/** Excludes reception day; counts the following open days using Seoul date-only input. */
export function addStoreBusinessDays(startDate: string, days: number, calendar: StoreBusinessCalendar): string {
  const start = storeCalendarDateSchema.parse(startDate);
  const count = z.number().int().min(1).max(33).parse(days);
  const verified = storeBusinessCalendarSchema.parse(calendar);
  const closed = new Set(verified.closureDates);
  const date = new Date(`${start}T12:00:00.000Z`);
  let remaining = count;
  // At least one open weekday and at most 366 closures give a finite upper bound.
  const limit = (count + verified.closureDates.length) * 7;
  for (let elapsed = 0; elapsed < limit; elapsed += 1) {
    date.setUTCDate(date.getUTCDate() + 1);
    const key = storeCalendarDateSchema.parse(date.toISOString().slice(0, 10));
    if (verified.businessWeekdays.includes(date.getUTCDay()) && !closed.has(key)) remaining -= 1;
    if (remaining === 0) return key;
  }
  throw new Error("예정일 계산 범위를 초과했습니다. 영업요일과 휴무일을 확인해 주세요.");
}
