// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

import { signedWonSchema, todayReceivedResponseSchema } from "@/domain/today-received-contracts";

export const dayCloseDateSchema = z.iso.date().refine((date) => !date.startsWith("0000-"));

/** Read-only report. Receivables are the current balance of intakes from the selected day. */
export const dayCloseReportSchema = todayReceivedResponseSchema.extend({
  intakeCount: z.number().int().nonnegative(),
  releaseCount: z.number().int().nonnegative(),
});
export type DayCloseReport = z.infer<typeof dayCloseReportSchema>;

/** The seven store days ending on endDate (YYYY-MM-DD), oldest first. */
export function weekEndingOn(endDate: string): string[] {
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  return Array.from({ length: 7 }, (_, index) => new Date(end - (6 - index) * 86_400_000).toISOString().slice(0, 10));
}

/**
 * '주간 지표 한 장': a separate light read for the day-close window, never part of the day
 * close itself. Counts use the day close's own rules; releaseLeadDays is the median days from intake to release over
 * that day's released intakes, null without releases.
 */
export const dayCloseWeekSchema = z.strictObject({
  scope: z.literal("COUNTER_NATIVE"), readOnly: z.literal(true), endDate: dayCloseDateSchema, timeZone: z.string().min(1),
  days: z.array(z.strictObject({
    businessDate: dayCloseDateSchema,
    intakeCount: z.number().int().nonnegative(),
    releaseCount: z.number().int().nonnegative(),
    releaseLeadDays: z.number().nonnegative().nullable(),
    /** The day close's 순수납 for that day (받은 돈 − 취소 − 환불), as a signed won string. */
    netWon: signedWonSchema,
  })).length(7),
}).refine(week => week.days.every((day, index) => day.businessDate === weekEndingOn(week.endDate)[index]));
export type DayCloseWeekReport = z.infer<typeof dayCloseWeekSchema>;
