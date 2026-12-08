// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

/*
 * 결제 '확인 필요'를 미정산 접수만 계산, D7: the
 * whole-store 전체 접수 and 결제 내역 lists (POST view ALL without a customer) are server pages of a fixed 100 rows. The
 * attention queue (미수·확인 필요) and one customer's list stay complete and unpaged.
 *
 * The cursor is a position only: the sort keys of the last row of the page (PostgreSQL's exact UTC microseconds as text,
 * never a JavaScript Date), which side of the PAYMENT_OCCURRED null partition that row is on, and the sha256 of the
 * canonical condition it was read under (payment-service.ts paymentListConditionDigest). It is not signed: the server
 * refuses a malformed cursor and one read under another condition, and claims no tamper detection. It never carries a
 * store, a price, an amount or a write revision.
 */

/** Rows per page of the whole-store 전체 접수 / 결제 내역 list. There is no client limit. */
export const PAYMENT_LIST_PAGE_SIZE = 100;
export const PAYMENT_LIST_CURSOR_MAX_LENGTH = 512;

function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/** An exact UTC microsecond instant as PostgreSQL prints it (to_char ... 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'). */
const microInstantSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{6}Z$/)
  .refine((value) => isCalendarDate(value.slice(0, 10)));

export const paymentListCursorPayloadSchema = z.object({
  v: z.literal(1),
  keys: z.object({
    /** PAYMENT_OCCURRED only: the row's latest transaction time, null on the null partition (no transaction). */
    occurredAt: microInstantSchema.nullable().optional(),
    createdAt: microInstantSchema,
    intakeId: z.uuid(),
  }).strict(),
  /** True when the row sorted in the PAYMENT_OCCURRED NULLS LAST partition. */
  nullPart: z.boolean(),
  conditionDigest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().superRefine((value, context) => {
  // The partition side and the transaction key must agree; neither is ever guessed from the other.
  if (value.nullPart ? value.keys.occurredAt !== null : value.keys.occurredAt === null) {
    context.addIssue({ code: "custom", path: ["nullPart"], message: "invalid cursor partition" });
  }
});
export type PaymentListCursor = z.infer<typeof paymentListCursorPayloadSchema>;

function base64Url(value: string): string {
  // The validated payload is ASCII only (instants, a UUID, hex), so btoa/atob work in the browser and on the server.
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function encodePaymentListCursor(value: PaymentListCursor): string {
  const encoded = base64Url(JSON.stringify(paymentListCursorPayloadSchema.parse(value)));
  if (encoded.length > PAYMENT_LIST_CURSOR_MAX_LENGTH) throw new Error("Payment list cursor too long");
  return encoded;
}

export function decodePaymentListCursor(value: string): PaymentListCursor {
  if (value.length === 0 || value.length > PAYMENT_LIST_CURSOR_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Invalid payment list cursor");
  }
  const text = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  if (base64Url(text) !== value) throw new Error("Noncanonical payment list cursor");
  return paymentListCursorPayloadSchema.parse(JSON.parse(text));
}

export const paymentListCursorSchema = z.string().max(PAYMENT_LIST_CURSOR_MAX_LENGTH).superRefine((value, context) => {
  try { decodePaymentListCursor(value); }
  catch { context.addIssue({ code: "custom", message: "목록 위치가 올바르지 않습니다. 처음부터 다시 조회해 주세요." }); }
});

/** True for the reads the server pages: view ALL over the whole store (no customer). */
export function isPagedPaymentListSearch(search: { view: "ATTENTION" | "ALL"; customerId?: string }): boolean {
  return search.view === "ALL" && search.customerId === undefined;
}

type PageList<Item extends { intakeId: string }, Pending> = {
  items: Item[];
  transferPending?: Pending;
  page?: { size: number; nextCursor: string | null; totalIntakeCount?: number };
};

/**
 * D8 '100건 더 보기': the next page appended to the shown list. Rows already shown are not repeated (de-duplicated by
 * intake), transfer-pending maps of both pages are merged, and the page-1 summary and total stay. A page that does not
 * follow the shown list's own cursor changes nothing (a stale or superseded read).
 */
export function appendPaymentListPage<
  Item extends { intakeId: string },
  Pending extends Record<string, unknown>,
  List extends PageList<Item, Pending>,
>(current: List | null, cursor: string, next: PageList<Item, Pending> & { page: { nextCursor: string | null } }): List | null {
  if (!current?.page || current.page.nextCursor !== cursor) return current;
  const shown = new Set(current.items.map((item) => item.intakeId));
  const items = [...current.items];
  for (const item of next.items) {
    if (shown.has(item.intakeId)) continue;
    shown.add(item.intakeId);
    items.push(item);
  }
  const transferPending = current.transferPending || next.transferPending
    ? { ...current.transferPending, ...next.transferPending } as Pending : undefined;
  return {
    ...current, items,
    ...(transferPending ? { transferPending } : {}),
    page: { ...current.page, nextCursor: next.page.nextCursor },
  };
}
