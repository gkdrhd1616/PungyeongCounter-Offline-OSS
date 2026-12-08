// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

import { isWorkspaceDateKey } from "./workspace-date-filter";
import { PAYMENT_LIST_PAGE_SIZE, paymentListCursorSchema } from "./payment-list-page";
import { transferPendingRecordSchema, transferPendingSummariesSchema } from "./transfer-pending-contracts";

// Money crosses the API as decimal integer text: sums must not lose precision.
export const paymentMoneySchema = z.string().regex(/^(0|[1-9][0-9]*)$/);
export const paymentSignedMoneySchema = z.string().regex(/^(0|-?[1-9][0-9]*)$/);
export const paymentOperationSchema = z.enum(["PAYMENT", "CANCELLATION", "REFUND"]);
export const paymentMethodSchema = z.enum(["CASH", "CARD", "BANK_TRANSFER"]);
export const paymentReadStateSchema = z.enum([
  "UNRECORDED", "PRICE_REVIEW", "LEDGER_REVIEW", "CANCELLED_REVIEW",
  "OUTSTANDING", "SETTLED", "NO_CHARGE", "OVERPAID",
]);
export const paymentReviewReasonSchema = z.enum([
  "NO_NATIVE_PAYMENT", "PRICE_NOT_CONFIRMED", "STARTING_PRICE",
  "PRICE_SNAPSHOT_CHANGED", "NEGATIVE_NET", "CANCELLED_INTAKE", "OVERPAYMENT",
]);
// UI2-16: optional period/order for the shared list read. They have no defaults:
// absent fields keep the original statement and its intake-date oldest-first order.
// item 1 (D1, D7): the attention queue (미수·확인 필요) and one customer's list stay complete and
// unpaged; the whole-store 전체 접수 / 결제 내역 list (view ALL, no customer) is a server page of 100 rows with a cursor.
export const paymentLedgerDateBasisSchema = z.enum(["INTAKE_CREATED", "PAYMENT_OCCURRED"]);
export const paymentLedgerOrderSchema = z.enum(["OLDEST_FIRST", "NEWEST_FIRST"]);
const paymentLedgerDateKeySchema = z.string().refine(isWorkspaceDateKey, "올바른 조회 날짜를 입력해 주세요.");
export const paymentLedgerSearchSchema = z.object({
  query: z.string().trim().max(120).default(""),
  view: z.enum(["ATTENTION", "ALL"]).default("ATTENTION"),
  customerId: z.uuid().optional(),
  dateBasis: paymentLedgerDateBasisSchema.optional(),
  dateFrom: paymentLedgerDateKeySchema.optional(),
  dateTo: paymentLedgerDateKeySchema.optional(),
  order: paymentLedgerOrderSchema.optional(),
  /**
   * D7 결제 내역: only intakes with a recorded payment, cancellation or refund (a valid allocation; paymentCount > 0 or
   * reversalCount > 0), filtered by the server so pages and the summary cover the same set. View ALL only.
   */
  recordedOnly: z.literal(true).optional(),
  /** D7: the next page of a whole-store view ALL list, exactly as the previous page returned it. */
  cursor: paymentListCursorSchema.optional(),
}).strict().superRefine((value, context) => {
  if ((value.dateFrom === undefined) !== (value.dateTo === undefined)) {
    context.addIssue({ code: "custom", path: [value.dateFrom === undefined ? "dateFrom" : "dateTo"],
      message: "조회 시작일과 종료일을 함께 보내 주세요." });
  } else if (value.dateFrom !== undefined && value.dateTo !== undefined && value.dateFrom > value.dateTo) {
    context.addIssue({ code: "custom", path: ["dateTo"], message: "조회 종료일은 시작일보다 빠를 수 없습니다." });
  }
  // A range or order is meaningless without the date it counts; never guess one.
  if ((value.dateFrom !== undefined || value.order !== undefined) && value.dateBasis === undefined) {
    context.addIssue({ code: "custom", path: ["dateBasis"], message: "기간·정렬 기준을 함께 보내 주세요." });
  }
  if (value.recordedOnly !== undefined && value.view !== "ALL") {
    context.addIssue({ code: "custom", path: ["recordedOnly"], message: "결제 내역은 전체 접수 범위에서만 고를 수 있습니다." });
  }
  // Only the whole-store view ALL is paged; the attention queue and one customer's list are always complete.
  if (value.cursor !== undefined && (value.view !== "ALL" || value.customerId !== undefined)) {
    context.addIssue({ code: "custom", path: ["cursor"], message: "이 목록은 나눠 읽지 않습니다." });
  }
});
export type PaymentLedgerSearch = z.infer<typeof paymentLedgerSearchSchema>;
export type PaymentLedgerDateBasis = z.infer<typeof paymentLedgerDateBasisSchema>;
export type PaymentLedgerOrder = z.infer<typeof paymentLedgerOrderSchema>;
export type PaymentLedgerPeriodFields = Pick<PaymentLedgerSearch, "dateBasis" | "dateFrom" | "dateTo" | "order">;
export type PaymentReadState = z.infer<typeof paymentReadStateSchema>;
export type PaymentReviewReason = z.infer<typeof paymentReviewReasonSchema>;

export const paymentCustomerScopeSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  phoneMasked: z.string().nullable(),
});
export type PaymentCustomerScope = z.infer<typeof paymentCustomerScopeSchema>;

export const paymentIntakeSummarySchema = z.object({
  intakeId: z.uuid(),
  intakeNo: z.string(),
  customerId: z.uuid(),
  customerName: z.string(),
  customerPhoneMasked: z.string().nullable(),
  createdAt: z.iso.datetime(),
  intakeState: z.enum(["CONFIRMED", "CANCELLED"]),
  totalWon: paymentMoneySchema,
  pricingComplete: z.boolean(),
  pricingHasStartingPrice: z.boolean(),
  legacyPaymentState: z.enum(["UNPAID", "PARTIAL", "PAID", "REFUNDED"]),
  paymentCount: z.number().int().nonnegative(),
  reversalCount: z.number().int().nonnegative(),
  receivedWon: paymentMoneySchema,
  cancelledWon: paymentMoneySchema,
  refundedWon: paymentMoneySchema,
  netRecordedWon: paymentSignedMoneySchema,
  referenceBalanceWon: paymentSignedMoneySchema.nullable(),
  pricingSnapshotChanged: z.boolean(),
  // Missing in older responses means no explicit non-monetary confirmation.
  noChargeConfirmed: z.boolean().optional(),
  state: paymentReadStateSchema,
  reviewReasons: z.array(paymentReviewReasonSchema),
  needsAttention: z.boolean(),
});
export type PaymentIntakeSummary = z.infer<typeof paymentIntakeSummarySchema>;

export const paymentLedgerSummarySchema = z.object({
  intakeCount: z.number().int().nonnegative(),
  unrecordedIntakeCount: z.number().int().nonnegative(),
  attentionIntakeCount: z.number().int().nonnegative(),
  priceReviewIntakeCount: z.number().int().nonnegative(),
  receivedWon: paymentMoneySchema,
  reversedWon: paymentMoneySchema,
  netRecordedWon: paymentSignedMoneySchema,
  referenceOutstandingWon: paymentMoneySchema,
  // 결정 1 (흐름 8차): display-only '미수 합계' (receivableDisplay). Missing in older responses.
  receivableTotalWon: paymentMoneySchema.optional(),
});
export type PaymentLedgerSummary = z.infer<typeof paymentLedgerSummarySchema>;

export const paymentAttentionSummaryResponseSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  summary: paymentLedgerSummarySchema,
});
export type PaymentAttentionSummaryResponse = z.infer<typeof paymentAttentionSummaryResponseSchema>;

export const paymentHandoffSummarySchema = paymentIntakeSummarySchema.pick({
  intakeId: true,
  totalWon: true,
  paymentCount: true,
  netRecordedWon: true,
  referenceBalanceWon: true,
  state: true,
  reviewReasons: true,
  needsAttention: true,
}).extend({
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  ledgerRevision: paymentMoneySchema,
});
export type PaymentHandoffSummary = z.infer<typeof paymentHandoffSummarySchema>;

/**
 * D7: the page facts of a whole-store view ALL read. totalIntakeCount (page 1 only) is the exact, uncapped count of the
 * whole condition, the same as summary.intakeCount; nextCursor is null on the last page.
 */
export const paymentLedgerListPageSchema = z.object({
  size: z.literal(PAYMENT_LIST_PAGE_SIZE),
  nextCursor: paymentListCursorSchema.nullable(),
  totalIntakeCount: z.number().int().nonnegative(),
}).strict();
export type PaymentLedgerListPage = z.infer<typeof paymentLedgerListPageSchema>;

const paymentLedgerListFields = {
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  view: z.enum(["ATTENTION", "ALL"]),
  // Optional for older server responses. A scoped request must verify its ID.
  customerScope: paymentCustomerScopeSchema.nullable().optional(),
  items: z.array(paymentIntakeSummarySchema),
  transferPending: transferPendingSummariesSchema.optional(),
  /** D7: echoed when the server applied the 결제 내역 filter, so a list is never shown under the other purpose. */
  recordedOnly: z.literal(true).optional(),
};

export const paymentLedgerListResponseSchema = z.object({
  ...paymentLedgerListFields,
  // Over the whole condition, also on a paged read (D7): never the sum of one page.
  summary: paymentLedgerSummarySchema,
  page: paymentLedgerListPageSchema.optional(),
}).superRefine((value, context) => {
  if (value.page && (value.view !== "ALL" || value.items.length > value.page.size
    || value.page.totalIntakeCount !== value.summary.intakeCount)) {
    context.addIssue({ code: "custom", path: ["page"], message: "invalid payment list page" });
  }
});
export type PaymentLedgerListResponse = z.infer<typeof paymentLedgerListResponseSchema>;

/**
 * D7: a later page (read with a cursor). It prices at most 100 rows and carries no summary or total; the client keeps the
 * page-1 summary and total, which cover the whole condition.
 */
export const paymentLedgerListMoreResponseSchema = z.object({
  ...paymentLedgerListFields,
  view: z.literal("ALL"),
  customerScope: z.null().optional(),
  items: z.array(paymentIntakeSummarySchema).max(PAYMENT_LIST_PAGE_SIZE),
  page: paymentLedgerListPageSchema.omit({ totalIntakeCount: true }),
}).strict();
export type PaymentLedgerListMoreResponse = z.infer<typeof paymentLedgerListMoreResponseSchema>;

export const paymentLedgerEntrySchema = z.object({
  paymentId: z.uuid(),
  operationKind: paymentOperationSchema,
  amountWon: paymentMoneySchema,
  allocatedToThisIntakeWon: paymentMoneySchema,
  originalPaymentId: z.uuid().nullable(),
  occurredAt: z.iso.datetime(),
  recordedAt: z.iso.datetime(),
  reason: z.string().nullable(),
  actorRole: z.string(),
  offlineDelivery: z.enum(["LOCAL_ONLY", "CAPTURE_REVIEW", "LOCAL", "AWAITING_RESULT", "APPLIED", "NEEDS_REVIEW"]).optional(),
  mobilePaymentHoldResolved: z.literal(true).optional(),
  tenders: z.array(z.object({
    tenderId: z.uuid(),
    method: paymentMethodSchema,
    amountWon: paymentMoneySchema,
    originalTenderId: z.uuid().nullable(),
  })),
  allocations: z.array(z.object({
    allocationId: z.uuid(),
    intakeId: z.uuid(),
    intakeNo: z.string(),
    amountWon: paymentMoneySchema,
    intakeVersionSnapshot: paymentMoneySchema,
    chargeTotalSnapshotWon: paymentMoneySchema,
    originalAllocationId: z.uuid().nullable(),
  })),
});
export type PaymentLedgerEntry = z.infer<typeof paymentLedgerEntrySchema>;

export const paymentLedgerDetailResponseSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  intake: paymentIntakeSummarySchema,
  entries: z.array(paymentLedgerEntrySchema),
  transferPending: transferPendingSummariesSchema.optional(),
  transferPendingRecords: z.array(transferPendingRecordSchema).optional(),
});
export type PaymentLedgerDetailResponse = z.infer<typeof paymentLedgerDetailResponseSchema>;
