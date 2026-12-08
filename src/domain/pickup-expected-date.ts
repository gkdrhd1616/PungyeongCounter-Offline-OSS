// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { storeCalendarDateSchema, type StoreBusinessCalendar } from "@/domain/store-business-calendar";

/**
 * UI2-11 store-pickup expected date chosen directly by staff. Screen checks: a past date blocks
 * confirmation with a visible reason, a closed day is a notice only, and nothing is auto-corrected.
 * UI2-11b (D-18 A): /api/intakes/submit and /api/intakes/submit-products also reject a past
 * non-delivery date as NOT_APPLIED (409 EXPECTED_DELIVERY_DATE_PAST, PICKUP_DATE_PAST_MESSAGE) using
 * the store's timezone. Delivery dates, DRAFT creation and intake corrections are not server-checked.
 */
export type PickupExpectedDateCheck = Readonly<{ blocked: boolean; message: string }>;

export const PICKUP_DATE_PAST_MESSAGE = "지난 날짜입니다. 오늘 이후 날짜를 다시 고르거나 ‘기본으로’를 눌러 주세요.";
export const PICKUP_DATE_INVALID_MESSAGE = "날짜를 확인할 수 없습니다. 달력에서 다시 골라 주세요.";
export const PICKUP_DATE_CLOSED_MESSAGE = "휴무일입니다. 손님과 수령일을 다시 확인해 주세요.";

export function isStoreClosedDate(date: string, calendar: StoreBusinessCalendar): boolean {
  const weekday = new Date(`${date}T12:00:00.000Z`).getUTCDay();
  return !calendar.businessWeekdays.includes(weekday) || calendar.closureDates.includes(date);
}

/** todayKey is the store-timezone date of reception. Only a configured calendar gives the closed-day notice;
 * the Mon–Fri compatibility fallback is not a store setting and is never presented as a closure. */
export function checkPickupExpectedDate(date: string, todayKey: string, calendar: StoreBusinessCalendar | null): PickupExpectedDateCheck | null {
  if (!storeCalendarDateSchema.safeParse(date).success) return { blocked: true, message: PICKUP_DATE_INVALID_MESSAGE };
  if (date < todayKey) return { blocked: true, message: PICKUP_DATE_PAST_MESSAGE };
  if (calendar?.source === "CONFIGURED" && isStoreClosedDate(date, calendar)) return { blocked: false, message: PICKUP_DATE_CLOSED_MESSAGE };
  return null;
}
