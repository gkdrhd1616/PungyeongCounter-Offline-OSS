// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

// O2-05 draft: a promise to transfer is never a payment or payment revision.
const money = z.string().regex(/^(0|[1-9][0-9]*)$/);
const positiveMoney = z.string().regex(/^[1-9][0-9]*$/)
  .refine(value => BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER));
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const transferPendingTimestampSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);

export const transferPendingPriceSnapshotSchema = z.object({
  intakeVersion: positiveMoney,
  priceFingerprint: sha256,
  chargeTotalWon: money.refine(value => BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER)),
  pricingComplete: z.boolean(),
  pricingHasStartingPrice: z.boolean(),
}).strict();
export type TransferPendingPriceSnapshot = z.infer<typeof transferPendingPriceSnapshotSchema>;

export const transferPendingRecordSchema = z.object({
  pendingId: z.uuid(),
  customerId: z.uuid(),
  intakeId: z.uuid(),
  expectedBasis: z.enum(["WHOLE_INTAKE", "STATED_AMOUNT", "UNKNOWN"]),
  expectedAmountWon: positiveMoney.nullable(),
  note: z.string().min(1).max(200).nullable(),
  recordedAt: transferPendingTimestampSchema,
  source: z.enum(["COUNTER_WEB", "OFFLINE_ORIGINAL"]),
  state: z.enum(["OPEN", "TRANSFER_RECEIVED", "CANCELLED"]),
  priceChanged: z.boolean(),
  intakeCancelled: z.boolean(),
  paymentReversedAfterClosure: z.boolean(),
}).strict().superRefine((value, context) => {
  if (value.expectedBasis === "STATED_AMOUNT" && value.expectedAmountWon === null
    || value.expectedBasis === "UNKNOWN" && value.expectedAmountWon !== null) {
    context.addIssue({ code: "custom", path: ["expectedAmountWon"], message: "예상 금액의 근거를 확인해 주세요." });
  }
  if (value.paymentReversedAfterClosure && value.state !== "TRANSFER_RECEIVED") {
    context.addIssue({ code: "custom", path: ["state"], message: "입금 연결 기록의 상태를 확인해 주세요." });
  }
});
export type TransferPendingRecord = z.infer<typeof transferPendingRecordSchema>;

export const transferPendingSummarySchema = z.object({
  openCount: z.number().int().nonnegative().max(1),
  knownExpectedWon: money,
  unknownCount: z.number().int().nonnegative().max(1),
}).strict().superRefine((value, context) => {
  if (value.unknownCount > value.openCount
    || value.openCount === 0 && value.knownExpectedWon !== "0"
    || value.unknownCount === value.openCount && value.knownExpectedWon !== "0") {
    context.addIssue({ code: "custom", message: "열린 이체 대기 요약의 근거를 확인해 주세요." });
  }
});
export type TransferPendingSummary = z.infer<typeof transferPendingSummarySchema>;
export const transferPendingSummariesSchema = z.record(z.uuid(), transferPendingSummarySchema);
export type TransferPendingSummaries = z.infer<typeof transferPendingSummariesSchema>;

/** A sibling response field. Do not extend paymentIntakeSummarySchema. */
export const transferPendingReadExtensionSchema = z.object({
  transferPending: transferPendingSummariesSchema.optional(),
}).strict();

/** Aggregate open promises only, without altering or accepting payment facts. */
export function summarizeTransferPendingRecords(records: readonly TransferPendingRecord[]): TransferPendingSummaries {
  const summaries: TransferPendingSummaries = {};
  const seen = new Set<string>();
  for (const value of records) {
    const record = transferPendingRecordSchema.parse(value);
    if (seen.has(record.pendingId)) throw new Error("duplicate transfer pending record");
    seen.add(record.pendingId);
    const summary = summaries[record.intakeId] ??= { openCount: 0, knownExpectedWon: "0", unknownCount: 0 };
    if (record.state !== "OPEN") continue;
    summary.openCount += 1;
    if (record.expectedAmountWon === null) summary.unknownCount += 1;
    else summary.knownExpectedWon = (BigInt(summary.knownExpectedWon) + BigInt(record.expectedAmountWon)).toString();
  }
  // Two open records are corrupt evidence, never silently counted as a valid promise.
  return transferPendingSummariesSchema.parse(summaries);
}
