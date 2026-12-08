// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

import { dayCloseDateSchema } from "@/domain/day-close-contracts";

/**
 * the '돈·연동' widget shows 점단가 and 객단가 next to the money taken.
 * - 받은 돈: the sum of the day's '받음(금액)' records, i.e. Counter-native PAYMENT ledger headers by their transaction
 *   time (occurred_at) in the store's own time zone, whatever the tender method. Cancellations and refunds are not
 *   subtracted here; the day close and '오늘 받은 돈' keep showing them.
 * - 점단가 = 받은 돈 ÷ 접수한 세탁물 점수: noncancelled items of the intakes accepted that day (the day close's intake rule).
 * - 객단가 = 받은 돈 ÷ 받은 고객 수: the distinct customers with a '받음' record that day.
 * Read only. A zero count gives no unit price ('—'); a failed read gives '미확인', never 0.
 */
export const TODAY_UNIT_PRICE_RANGES = [7, 30] as const;
export type TodayUnitPriceRange = (typeof TODAY_UNIT_PRICE_RANGES)[number];

const wonSchema = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);

/** The `length` store days ending on endDate (YYYY-MM-DD), oldest first. */
export function daysEndingOn(endDate: string, length: number): string[] {
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  return Array.from({ length }, (_, index) => new Date(end - (length - 1 - index) * 86_400_000).toISOString().slice(0, 10));
}

export const todayUnitPriceDaySchema = z.strictObject({
  businessDate: dayCloseDateSchema,
  /** Sum of that day's PAYMENT headers (won, non-negative integer string). */
  receivedWon: wonSchema,
  /** Noncancelled items of the intakes accepted that day. */
  itemCount: z.number().int().nonnegative(),
  /** Distinct customers with a PAYMENT header that day. */
  payingCustomerCount: z.number().int().nonnegative(),
});
export type TodayUnitPriceDay = z.infer<typeof todayUnitPriceDaySchema>;

export const todayUnitPriceResponseSchema = z.strictObject({
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  /** The store's calendar date of the read (today), the last day in `days`. */
  endDate: dayCloseDateSchema,
  timeZone: z.string().min(1).max(64),
  readAt: z.iso.datetime(),
  days: z.array(todayUnitPriceDaySchema).min(7).max(30),
}).refine((report) => (TODAY_UNIT_PRICE_RANGES as readonly number[]).includes(report.days.length)
  && report.days.every((day, index) => day.businessDate === daysEndingOn(report.endDate, report.days.length)[index]));
export type TodayUnitPriceResponse = z.infer<typeof todayUnitPriceResponseSchema>;

/** Won per unit, rounded half up, without floating point; null when there is nothing to divide by. */
export function unitPriceWon(receivedWon: string, count: number): string | null {
  if (!Number.isSafeInteger(count) || count <= 0 || !/^(0|[1-9][0-9]*)$/.test(receivedWon)) return null;
  const divisor = BigInt(count);
  return ((BigInt(receivedWon) * BigInt(2) + divisor) / (divisor * BigInt(2))).toString();
}

/** The days added up (a range's totals): money, items and the sum of each day's paying customers. */
export function sumUnitPriceDays(days: readonly TodayUnitPriceDay[]) {
  return days.reduce((total, day) => ({
    receivedWon: (BigInt(total.receivedWon) + BigInt(day.receivedWon)).toString(),
    itemCount: total.itemCount + day.itemCount,
    payingCustomerCount: total.payingCustomerCount + day.payingCustomerCount,
  }), { receivedWon: "0", itemCount: 0, payingCustomerCount: 0 });
}
