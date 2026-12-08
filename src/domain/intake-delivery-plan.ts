// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

/** Calendar weekdays: Sunday=0 ... Saturday=6. NULL means no confirmed schedule. */
export const deliveryWeekdaysSchema = z.array(z.number().int().min(0).max(6)).min(1).max(7)
  .refine((days) => days.every((day, index) => index === 0 || days[index - 1] < day),
    "배송 요일은 중복 없이 일요일부터 순서대로 지정해 주세요.").nullable();

export function sameDeliveryWeekdays(left: number[] | null, right: number[] | null): boolean {
  return left === null || right === null ? left === right
    : left.length === right.length && left.every((day, index) => day === right[index]);
}

function plannedDate(readyDate: string | null, weekdays: number[] | null): string | null {
  if (readyDate === null || weekdays === null) return null;
  const date = new Date(`${readyDate}T12:00:00.000Z`);
  for (let offset = 0; offset < 7; offset += 1) {
    if (weekdays.includes(date.getUTCDay())) return z.iso.date().parse(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  throw new Error("배송 요일을 확인해 주세요.");
}

export const intakeDeliveryPlanSchema = z.object({
  schemaVersion: z.literal(1),
  // Clearing an existing ready date retains its original weekday snapshot.
  readyDate: z.iso.date().nullable(),
  weekdays: deliveryWeekdaysSchema,
  plannedDate: z.iso.date().nullable(),
}).strict().superRefine((value, context) => {
  try {
    if (value.plannedDate === plannedDate(value.readyDate, value.weekdays)) return;
  } catch { /* Out-of-range dates are invalid, never silently clamped. */ }
  context.addIssue({ code: "custom", path: ["plannedDate"], message: "기준일과 배송 요일에 맞는 배송 예정일을 확인해 주세요." });
});

export type IntakeDeliveryPlan = z.infer<typeof intakeDeliveryPlanSchema>;

/** Inclusive: the ready date itself is eligible. No browser/server timezone drift. */
export function buildIntakeDeliveryPlan(readyDate: string | null, weekdays: number[] | null): IntakeDeliveryPlan {
  const ready = z.iso.date().nullable().parse(readyDate);
  const days = deliveryWeekdaysSchema.parse(weekdays);
  return intakeDeliveryPlanSchema.parse({ schemaVersion: 1, readyDate: ready, weekdays: days, plannedDate: plannedDate(ready, days) });
}

export function sameIntakeDeliveryPlan(left: IntakeDeliveryPlan | null | undefined, right: IntakeDeliveryPlan | null | undefined): boolean {
  if (left == null || right == null) return left == null && right == null;
  return left.schemaVersion === right.schemaVersion && left.readyDate === right.readyDate
    && left.plannedDate === right.plannedDate && sameDeliveryWeekdays(left.weekdays, right.weekdays);
}
