// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import type { PaymentChargeBasis } from "@/domain/payment-charge-basis";
import {
  paymentChargeBasisBlockedReasonSchema,
} from "@/domain/payment-charge-basis-contracts";
import {
  paymentPostingRequestSchema,
  paymentPriceFingerprintSchema,
  type PaymentPostingRequest,
} from "@/domain/payment-posting-contracts";
import { paymentMoneySchema, paymentSignedMoneySchema } from "@/domain/payment-contracts";

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const OPERATION_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;

export const paymentReflectionHoldOperationKeySchema = z.string()
  .min(8)
  .max(200)
  .regex(OPERATION_KEY_PATTERN);

export type PaymentReflectionHoldPaymentRequest = Extract<
  PaymentPostingRequest,
  { operationKind: "PAYMENT" }
>;

function sumMoney(values: readonly { amountWon: string }[]): bigint {
  return values.reduce((total, value) => total + BigInt(value.amountWon), 0n);
}

/**
 * A hold preserves one complete, already-performed PAYMENT request for one
 * intended intake. It cannot be used for a cancellation, refund, or a partial
 * copy of the external transaction.
 */
export const paymentReflectionHoldPaymentRequestSchema = paymentPostingRequestSchema
  .superRefine((request, context) => {
    if (request.operationKind !== "PAYMENT") {
      context.addIssue({
        code: "custom",
        path: ["operationKind"],
        message: "수납 반영 대기는 실제 완료한 수납 요청만 보존합니다.",
      });
      return;
    }
    if (request.allocations.length !== 1) {
      context.addIssue({
        code: "custom",
        path: ["allocations"],
        message: "수납 반영 대기 한 건은 의도한 접수 한 건만 보존합니다.",
      });
    }
    const amountWon = BigInt(request.amountWon);
    if (sumMoney(request.tenders) !== amountWon) {
      context.addIssue({
        code: "custom",
        path: ["tenders"],
        message: "반영 대기 거래액과 결제수단 합계가 같아야 합니다.",
      });
    }
    if (sumMoney(request.allocations) !== amountWon) {
      context.addIssue({
        code: "custom",
        path: ["allocations"],
        message: "반영 대기 거래액 전부를 의도한 접수에 보존해야 합니다.",
      });
    }
  })
  .transform((request) => request as PaymentReflectionHoldPaymentRequest);

export const paymentReflectionHoldChargeBasisSnapshotSchema = z.object({
  intakeVersion: paymentMoneySchema,
  chargeBasisFingerprint: paymentPriceFingerprintSchema,
  fullPriceFingerprint: paymentPriceFingerprintSchema,
  confirmedChargeWon: paymentMoneySchema,
  netRecordedWon: paymentSignedMoneySchema,
  arithmeticRemainingWon: paymentMoneySchema,
  referenceCapacityWon: paymentMoneySchema.nullable(),
  historyCoverageConfirmed: z.boolean(),
  ledgerRevision: paymentMoneySchema,
  blockedReasons: z.array(paymentChargeBasisBlockedReasonSchema).max(16),
}).strict().superRefine((snapshot, context) => {
  const confirmed = BigInt(snapshot.confirmedChargeWon);
  const net = BigInt(snapshot.netRecordedWon);
  const expectedArithmetic = confirmed > net ? confirmed - net : 0n;
  if (BigInt(snapshot.arithmeticRemainingWon) !== expectedArithmetic) {
    context.addIssue({
      code: "custom",
      path: ["arithmeticRemainingWon"],
      message: "확정액과 순수납액의 산술 잔액이 일치해야 합니다.",
    });
  }
  if (new Set(snapshot.blockedReasons).size !== snapshot.blockedReasons.length) {
    context.addIssue({
      code: "custom",
      path: ["blockedReasons"],
      message: "같은 차단 사유를 중복해서 보낼 수 없습니다.",
    });
  }
  const hasHistoryBlocker = snapshot.blockedReasons.includes("PAYMENT_HISTORY_UNCONFIRMED");
  if (snapshot.historyCoverageConfirmed === hasHistoryBlocker) {
    context.addIssue({
      code: "custom",
      path: ["historyCoverageConfirmed"],
      message: "결제 이력 확인 상태와 차단 사유가 일치해야 합니다.",
    });
  }
  if (snapshot.blockedReasons.length > 0 && snapshot.referenceCapacityWon !== null) {
    context.addIssue({
      code: "custom",
      path: ["referenceCapacityWon"],
      message: "차단 사유가 있으면 참고 상한을 사용할 수 없습니다.",
    });
  }
  if (snapshot.blockedReasons.length === 0
    && snapshot.referenceCapacityWon !== snapshot.arithmeticRemainingWon) {
    context.addIssue({
      code: "custom",
      path: ["referenceCapacityWon"],
      message: "차단 사유가 없으면 참고 상한과 산술 잔액이 일치해야 합니다.",
    });
  }
});
export type PaymentReflectionHoldChargeBasisSnapshot = z.infer<
  typeof paymentReflectionHoldChargeBasisSnapshotSchema
>;

export function paymentReflectionHoldChargeBasisSnapshot(
  basis: PaymentChargeBasis,
): PaymentReflectionHoldChargeBasisSnapshot {
  return paymentReflectionHoldChargeBasisSnapshotSchema.parse({
    intakeVersion: basis.intakeVersion,
    chargeBasisFingerprint: basis.chargeBasisFingerprint,
    fullPriceFingerprint: basis.fullPriceFingerprint,
    confirmedChargeWon: basis.confirmedChargeWon,
    netRecordedWon: basis.netRecordedWon,
    arithmeticRemainingWon: basis.arithmeticRemainingWon,
    referenceCapacityWon: basis.referenceCapacityWon,
    historyCoverageConfirmed: basis.historyCoverageConfirmed,
    ledgerRevision: basis.ledgerRevision,
    blockedReasons: basis.blockedReasons,
  });
}

export const paymentReflectionHoldReasonSchema = z.enum([
  "PRICE_OR_LEDGER_CHANGED",
  "CAPACITY_EXCEEDED",
  "HISTORY_COVERAGE_UNKNOWN",
  "CHARGE_BASIS_REVIEW_REQUIRED",
  "CONFIRMED_PORTION_NOT_SUPPORTED",
]);
export type PaymentReflectionHoldReason = z.infer<typeof paymentReflectionHoldReasonSchema>;

export const paymentReflectionHoldEvidenceKindSchema = z.enum([
  "OPERATOR_CONFIRMED",
  "AUTHORITATIVE_EXTERNAL_RECORD",
  "RECEIPT_ARTIFACT",
]);
export type PaymentReflectionHoldEvidenceKind = z.infer<
  typeof paymentReflectionHoldEvidenceKindSchema
>;

export const paymentReflectionHoldEvidenceSchema = z.object({
  kind: paymentReflectionHoldEvidenceKindSchema,
  sourceSystem: z.string().min(1).max(40).regex(/^[A-Z][A-Z0-9_]*$/),
  externalTransactionId: z.string().min(1).max(200).regex(/^[A-Za-z0-9._:-]+$/).optional(),
  evidenceSha256: z.string().regex(SHA256_PATTERN),
}).strict();
export type PaymentReflectionHoldEvidence = z.infer<typeof paymentReflectionHoldEvidenceSchema>;

export const paymentReflectionHoldRequestSchema = z.object({
  holdOperationKey: paymentReflectionHoldOperationKeySchema,
  paymentRequest: paymentReflectionHoldPaymentRequestSchema,
  expectedChargeBasis: paymentReflectionHoldChargeBasisSnapshotSchema,
  evidence: paymentReflectionHoldEvidenceSchema,
}).strict().superRefine((request, context) => {
  if (request.holdOperationKey === request.paymentRequest.operationKey) {
    context.addIssue({
      code: "custom",
      path: ["holdOperationKey"],
      message: "반영 대기 요청 번호와 원 수납 요청 번호를 구분해 주세요.",
    });
  }
});
export type PaymentReflectionHoldRequest = z.infer<typeof paymentReflectionHoldRequestSchema>;

export const paymentReflectionHoldStateSchema = z.enum([
  "OPEN",
  "RESOLVED_TO_NATIVE_PAYMENT",
]);
export type PaymentReflectionHoldState = z.infer<
  typeof paymentReflectionHoldStateSchema
>;

export const paymentReflectionHoldRecordSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"),
  holdId: z.uuid(),
  state: paymentReflectionHoldStateSchema,
  holdOperationKey: paymentReflectionHoldOperationKeySchema,
  holdRequestSha256: z.string().regex(SHA256_PATTERN),
  paymentRequestSha256: z.string().regex(SHA256_PATTERN),
  holdReason: paymentReflectionHoldReasonSchema,
  paymentRequest: paymentReflectionHoldPaymentRequestSchema,
  expectedChargeBasis: paymentReflectionHoldChargeBasisSnapshotSchema,
  currentChargeBasisAtHold: paymentReflectionHoldChargeBasisSnapshotSchema,
  evidence: paymentReflectionHoldEvidenceSchema,
  recordedAt: z.iso.datetime(),
}).strict();
export type PaymentReflectionHoldRecord = z.infer<typeof paymentReflectionHoldRecordSchema>;

export const paymentReflectionHoldResultSchema = z.object({
  hold: paymentReflectionHoldRecordSchema,
  replayed: z.boolean(),
}).strict();
export type PaymentReflectionHoldResult = z.infer<typeof paymentReflectionHoldResultSchema>;

export const paymentReflectionHoldListSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  intakeId: z.uuid(),
  currentChargeBasis: paymentReflectionHoldChargeBasisSnapshotSchema,
  holds: z.array(paymentReflectionHoldRecordSchema),
}).strict();
export type PaymentReflectionHoldList = z.infer<typeof paymentReflectionHoldListSchema>;
