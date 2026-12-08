// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { paymentIntakeSummarySchema, paymentMethodSchema, paymentMoneySchema, paymentOperationSchema, paymentSignedMoneySchema } from "@/domain/payment-contracts";
import { paymentChargeBasisSchema } from "@/domain/payment-charge-basis-contracts";
import { paymentCheckoutDiscountSchema } from "@/domain/checkout-discount-plan";
import { isPaymentReasonValid, normalizePaymentReason } from "@/domain/payment-reason";
// 사업주 정정: the display of an original's actorRole (below), from its one owner, for the posting window.
export { AUTOMATIC_PAYMENT_CORRECTION_GUIDANCE, isAutomaticPaymentActorRole, paymentEntrySourceBadge } from "@/domain/payment-entry-source";

export const FIRST_PAYMENT_CONFIRMATION = "이번에 적는 수납 외에, 이 접수에 아직 기록하지 않은 이전 수납·취소·환불이 없음을 확인했습니다.";
export const PAYMENT_RECORDING_BOUNDARY = "실제로 완료한 수납·취소·환불을 기록합니다. 카드 승인·취소나 은행 송금은 실행하지 않습니다.";
export const positivePaymentMoneySchema = paymentMoneySchema.refine((value) => /^[1-9][0-9]*$/.test(value) && value.length <= 16 && BigInt(value) <= 9007199254740991n);
export const paymentPriceFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const paymentPostingReasonSchema = z.string().transform(normalizePaymentReason).refine(isPaymentReasonValid);
const expectedIntakeSchema = z.object({
  intakeId: z.uuid(),
  expectedPriceFingerprint: paymentPriceFingerprintSchema,
  expectedLedgerRevision: paymentMoneySchema,
}).strict();
export const paymentFirstRecordConfirmationSchema = z.object({
  confirmedNoUnrecordedHistory: z.literal(true),
  legacyDifferenceReason: paymentPostingReasonSchema.nullable(),
}).strict();
export type PaymentFirstRecordConfirmation = z.infer<
  typeof paymentFirstRecordConfirmationSchema
>;
// 세탁물 시트 2단계: the garments (laundry_items.id) one allocation pays or reverses.
// Optional with no default: a request without it keeps exactly its canonical form and hash, and is split over the
// determined garments by PROPORTIONAL_LAST_REMAINDER_V1 (or stays intake-level where the intake has no garment basis).
export const paymentGarmentSelectionSchema = z.array(z.uuid()).min(1).max(100);
const common = {
  operationKey: z.string().min(8).max(200).regex(/^[A-Za-z0-9._:-]+$/),
  customerId: z.uuid(),
  expectedCustomerFingerprint: paymentPriceFingerprintSchema,
  amountWon: positivePaymentMoneySchema,
  occurredAt: z.iso.datetime({ offset: true }),
  confirmedExternalAction: z.literal(true),
};
const paymentSchema = z.object({
  ...common,
  operationKind: z.literal("PAYMENT"),
  reason: paymentPostingReasonSchema.nullable(),
  tenders: z.array(z.object({ method: paymentMethodSchema, amountWon: positivePaymentMoneySchema }).strict()).min(1).max(20),
  allocations: z.array(expectedIntakeSchema.extend({
    amountWon: positivePaymentMoneySchema,
    firstRecordConfirmation: paymentFirstRecordConfirmationSchema.nullable(),
    itemIds: paymentGarmentSelectionSchema.optional(),
  }).strict()).min(1).max(100),
  // 결제 팝업 직원 할인: optional with no default, so a request without it keeps its canonical form and hash.
  // It is recorded with this payment in the same transaction or not at all (src/server/checkout-discount-posting.ts).
  checkoutDiscount: paymentCheckoutDiscountSchema.optional(),
}).strict();
// Omitted mode is the historical whole-price contract. Never add a default:
// previously frozen requests must keep exactly the same canonical hash.
const confirmedPortionPaymentSchema = paymentSchema.extend({
  chargeBasisMode: z.literal("CONFIRMED_PORTION"),
  allocations: z.array(expectedIntakeSchema.extend({
    amountWon: positivePaymentMoneySchema,
    firstRecordConfirmation: paymentFirstRecordConfirmationSchema.nullable(),
    expectedConfirmedChargeFingerprint: paymentPriceFingerprintSchema,
    itemIds: paymentGarmentSelectionSchema.optional(),
  }).strict()).length(1),
  // A confirmed-portion payment never takes the popup discount (its charge basis is fixed by its own fingerprint).
  checkoutDiscount: z.undefined().optional(),
}).strict();
const reversalSchema = z.object({
  ...common,
  operationKind: z.enum(["CANCELLATION", "REFUND"]),
  originalPaymentId: z.uuid(),
  expectedOriginalRevision: paymentMoneySchema,
  reason: paymentPostingReasonSchema,
  tenders: z.array(z.object({ originalTenderId: z.uuid(), amountWon: positivePaymentMoneySchema }).strict()).min(1).max(20),
  allocations: z.array(expectedIntakeSchema.extend({
    originalAllocationId: z.uuid(), amountWon: positivePaymentMoneySchema,
    itemIds: paymentGarmentSelectionSchema.optional(),
  }).strict()).min(1).max(100),
}).strict();
export const paymentPostingRequestSchema = z.union([paymentSchema, confirmedPortionPaymentSchema, reversalSchema]);
export type PaymentPostingRequest = z.infer<typeof paymentPostingRequestSchema>;

// 세탁물 시트 2단계: the quote of one intake per garment, read-only. GARMENT: each garment's due (own amount + fee shares,
// null while undetermined), net paid on its garment rows and what it still owes. INTAKE_LEVEL_ONLY: the intake's price rows
// have no garment basis (legacy), so payments stay intake-level. intakeLevelNetWon is the net of the allocations without
// garment rows ("접수 단위 결제"), shown apart from the garments. Optional and additive: older readers ignore it.
// INTAKE_LEVEL_MONEY (see src/domain/garment-sheet/money.ts): while intakeLevelNetWon is not 0 a
// garment's outstanding is unknown: outstandingWon is null with outstandingStatus INTAKE_LEVEL_PAID (shown as
// GARMENT_OUTSTANDING_INTAKE_LEVEL_TEXT), and determinedOutstandingWon is null with the same ledger-level status. A garment
// amount is never money to collect: what is owed is the intake's balance (summary).
export const paymentGarmentLedgerSchema = z.object({
  basis: z.enum(["GARMENT", "INTAKE_LEVEL_ONLY"]),
  algorithm: z.literal("PROPORTIONAL_LAST_REMAINDER_V1"),
  intakeLevelNetWon: paymentSignedMoneySchema,
  determinedOutstandingWon: paymentMoneySchema.nullable(),
  outstandingStatus: z.enum(["KNOWN", "INTAKE_LEVEL_PAID", "NO_GARMENT_BASIS"]),
  unallocatedFeeWon: paymentMoneySchema,
  allDetermined: z.boolean(),
  garments: z.array(z.object({
    itemId: z.uuid(), itemSeq: z.number().int().min(1),
    state: z.enum(["DETERMINED", "UNDETERMINED", "CANCELLED"]),
    dueWon: paymentMoneySchema.nullable(), paidNetWon: paymentMoneySchema, outstandingWon: paymentMoneySchema.nullable(),
    outstandingStatus: z.enum(["KNOWN", "UNDETERMINED_PRICE", "CANCELLED", "INTAKE_LEVEL_PAID"]),
    undeterminedReasons: z.array(z.string()),
  }).strict()),
}).strict().refine((ledger) => (ledger.determinedOutstandingWon === null) === (ledger.outstandingStatus === "INTAKE_LEVEL_PAID")
  && ledger.garments.every((garment) => (garment.outstandingWon === null) === (garment.outstandingStatus !== "KNOWN")),
"옷별 미수는 확인된 경우에만 금액으로 보입니다.");
export type PaymentGarmentLedger = z.infer<typeof paymentGarmentLedgerSchema>;

export const paymentPostingIntakeSchema = z.object({
  summary: paymentIntakeSummarySchema,
  intakeVersion: paymentMoneySchema,
  priceFingerprint: paymentPriceFingerprintSchema,
  ledgerRevision: paymentMoneySchema,
  canReceivePayment: z.boolean(),
  paymentBlockedReason: z.string().nullable(),
  firstRecordConfirmationRequired: z.boolean(),
  legacyDifferenceReasonRequired: z.boolean(),
  // Existing pre-posting ledger rows may lack an explicit history reconciliation.
  historyCoverageConfirmed: z.boolean(),
  items: z.array(z.object({ itemId: z.uuid(), itemName: z.string(), tagLabel: z.string().nullable(), tagColorCode: z.string().max(32).nullable().optional() })),
  confirmedPortion: z.object({
    basis: paymentChargeBasisSchema,
    canReceivePayment: z.boolean(),
    paymentBlockedReason: z.string().nullable(),
  }).strict().optional(),
  garmentLedger: paymentGarmentLedgerSchema.optional(),
  // 결제 팝업 직원 할인: per garment, its current final price and why the popup discount is refused (null:
  // it may take one). Read with the garment quote only; the popup previews from it and the payment checks it again.
  checkoutDiscountItems: z.array(z.object({
    itemId: z.uuid(), finalPriceWon: paymentMoneySchema.nullable(), blockedReason: z.string().nullable(),
  }).strict()).optional(),
});
export type PaymentPostingIntake = z.infer<typeof paymentPostingIntakeSchema>;
export const paymentOriginalSchema = z.object({
  paymentId: z.uuid(), occurredAt: z.iso.datetime(), amountWon: paymentMoneySchema,
  remainingWon: paymentMoneySchema, revision: paymentMoneySchema,
  // 사업주 정정: the original header's actor_role (ORDERHUB_PG, ORDERHUB_MONEY, LOCAL_API, …),
  // read by the server, for display only. Optional and additive: older responses and fixtures still parse, a reader
  // treats a missing value as a staff record, and nothing posted ever takes it from a request body.
  actorRole: z.string().min(1).max(40).optional(),
  tenders: z.array(z.object({ tenderId: z.uuid(), method: paymentMethodSchema, amountWon: paymentMoneySchema, remainingWon: paymentMoneySchema })),
  allocations: z.array(z.object({
    allocationId: z.uuid(), intakeId: z.uuid(), intakeNo: z.string(), amountWon: paymentMoneySchema,
    remainingWon: paymentMoneySchema, intakeVersionSnapshot: paymentMoneySchema,
    chargeTotalSnapshotWon: paymentMoneySchema, priceFingerprintSnapshot: paymentPriceFingerprintSchema.nullable(),
    // 세탁물 시트 2단계: present only when the allocation was split by garment; a reversal of it names garments from here.
    itemAllocations: z.array(z.object({
      itemAllocationId: z.uuid(), itemId: z.uuid(), amountWon: paymentMoneySchema, remainingWon: paymentMoneySchema,
    }).strict()).optional(),
  })),
});
export type PaymentOriginal = z.infer<typeof paymentOriginalSchema>;
export const paymentPostingContextSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), readOnly: z.literal(true), anchorIntakeId: z.uuid(),
  customer: z.object({ customerId: z.uuid(), name: z.string(), fullPhone: z.string().nullable(), identityFingerprint: paymentPriceFingerprintSchema }),
  intakes: z.array(paymentPostingIntakeSchema), originals: z.array(paymentOriginalSchema),
  firstRecordConfirmationText: z.literal(FIRST_PAYMENT_CONFIRMATION),
  recordingBoundaryText: z.literal(PAYMENT_RECORDING_BOUNDARY),
  capabilities: z.object({
    confirmedPortion: z.object({ supported: z.literal(true), enabled: z.boolean(), ready: z.boolean() }).strict(),
    reflectionHold: z.object({ supported: z.literal(true), enabled: z.boolean(), ready: z.boolean() }).strict(),
  }).strict().optional(),

});
export type PaymentPostingContext = z.infer<typeof paymentPostingContextSchema>;

export const paymentPostingResultSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), operationKey: z.string(), paymentId: z.uuid(),
  operationKind: paymentOperationSchema, amountWon: positivePaymentMoneySchema,
  occurredAt: z.iso.datetime(), recordedAt: z.iso.datetime(),
  intakeIds: z.array(z.uuid()), replayed: z.boolean(),
  chargeBasisMode: z.literal("CONFIRMED_PORTION").optional(),
  confirmedPortion: z.object({
    intakeId: z.uuid(), chargeBasisFingerprint: paymentPriceFingerprintSchema,
  }).strict().optional(),
});
export type PaymentPostingResult = z.infer<typeof paymentPostingResultSchema>;
