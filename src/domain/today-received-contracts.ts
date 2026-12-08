// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

/**
 * 결정 3: '오늘 받은 돈', a read-only view of today's money movements in the
 * Counter native payment ledger. "Today" is the store's calendar day in its own time zone (stores.timezone), and a
 * ledger line belongs to the day of its transaction time (occurred_at), the same basis as the 결제·미수 거래일 period.
 * A cancellation or refund made today counts today, even when the original payment was on an earlier day.
 * Nothing here records, recalculates or changes money: the server only adds up existing ledger lines.
 */
export const TODAY_RECEIVED_METHODS = ["CASH", "CARD", "BANK_TRANSFER"] as const;
export type TodayReceivedMethod = (typeof TODAY_RECEIVED_METHODS)[number];
export const TODAY_RECEIVED_METHOD_LABELS: Readonly<Record<TodayReceivedMethod, string>> = {
  CASH: "현금", CARD: "카드", BANK_TRANSFER: "계좌이체",
};

const wonSchema = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
export const signedWonSchema = z.string().regex(/^(0|-?[1-9][0-9]{0,15})$/);
const bucketSchema = z.strictObject({
  /** Sum of the ledger header amounts of this kind today. */
  totalWon: wonSchema,
  /** Number of ledger headers (one per recorded payment, cancellation or refund). */
  count: z.number().int().nonnegative(),
  /** The same total split by tender method; the three always add up to totalWon. */
  byMethod: z.strictObject({ CASH: wonSchema, CARD: wonSchema, BANK_TRANSFER: wonSchema }),
});
export type TodayReceivedBucket = z.infer<typeof bucketSchema>;

export const todayReceivedResponseSchema = z.strictObject({
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  /** The store's calendar date this answer covers (YYYY-MM-DD). */
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timeZone: z.string().min(1).max(64),
  /** When the server read the ledger. */
  readAt: z.iso.datetime(),
  received: bucketSchema,
  cancelled: bucketSchema,
  refunded: bucketSchema,
  /** received − cancelled − refunded. It can be negative on a day of large refunds. */
  netWon: signedWonSchema,
  /**
   * '새 미수': the intakes created on businessDate that the 결제·미수 display rule (결정 1, receivable-display.ts) shows
   * as '미수 N원', their count and the sum of those amounts. null when only this part could not be read, so the other
   * figures still show and this line alone is '미확인'.
   */
  newReceivables: z.strictObject({ intakeCount: z.number().int().nonnegative(), totalWon: wonSchema }).nullable(),
});
export type TodayReceivedResponse = z.infer<typeof todayReceivedResponseSchema>;

/** "12,000원" from a non-negative or negative integer string, without floating point. */
export function formatTodayReceivedWon(value: string): string {
  const negative = value.startsWith("-");
  const digits = negative ? value.slice(1) : value;
  return `${negative ? "−" : ""}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}원`;
}
