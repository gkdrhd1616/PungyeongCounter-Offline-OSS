// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { paymentIntakeSummarySchema, paymentMoneySchema } from "@/domain/payment-contracts";

// Process IDs, original catalog/method facts and the original payment ledger are immutable.
const won = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const processPriceTermsSchema = z.object({
  manualPriceWon: won.nullable(), basePriceWon: won.nullable(), surchargeWon: won.nullable(),
  listPriceWon: won.nullable(), discountBasisPoints: z.number().int().min(0).max(10000),
  discountWon: won.nullable(), finalPriceWon: won.nullable(),
  priceStatus: z.string().nullable(), isStartingPrice: z.boolean(),
});
export type ProcessPriceTerms = z.infer<typeof processPriceTermsSchema>;

export const processPriceCorrectionExpectedSchema = z.object({
  intakeVersion: z.number().int().positive(), itemUpdatedAt: z.iso.datetime(),
  priceFingerprint: fingerprint, paymentLedgerRevision: paymentMoneySchema,
}).strict();
export const processPriceCorrectionChangeSchema = z.object({
  processLineId: z.uuid(),
  // Explicit before-discount price. Zero is valid; unknown prices can be omitted.
  newListPriceWon: won.max(10000000),
}).strict();
export const processPriceCorrectionPreviewRequestSchema = z.object({
  expected: processPriceCorrectionExpectedSchema,
  changes: z.array(processPriceCorrectionChangeSchema).min(1).max(11).refine(
    (lines) => new Set(lines.map((line) => line.processLineId)).size === lines.length,
    "같은 공정을 두 번 정정할 수 없습니다.",
  ),
  reason: z.string().trim().min(1, "정정 사유를 입력해 주세요.").max(500),
}).strict();
export const processPriceCorrectionRequestSchema = processPriceCorrectionPreviewRequestSchema.extend({
  operationKey: z.string().min(8).max(200).regex(/^[A-Za-z0-9._:-]+$/), quoteHash: fingerprint,
}).strict();
export type ProcessPriceCorrectionExpected = z.infer<typeof processPriceCorrectionExpectedSchema>;
export type ProcessPriceCorrectionPreviewRequest = z.infer<typeof processPriceCorrectionPreviewRequestSchema>;
export type ProcessPriceCorrectionRequest = z.infer<typeof processPriceCorrectionRequestSchema>;

export const processPriceCorrectionLineSchema = z.object({
  processLineId: z.uuid(), lineSeq: z.number().int().positive(), label: z.string(),
  role: z.enum(["BASE", "ADDITIONAL"]), catalogItemName: z.string().nullable(),
  laundryMethodName: z.string().nullable(), original: processPriceTermsSchema,
  current: processPriceTermsSchema, priceRevision: paymentMoneySchema,
  productGroupPrice: z.object({ groupId: z.uuid(), label: z.string() }).strict().optional(),
});
export const processPriceCorrectionLineChangeSchema = z.object({
  processLineId: z.uuid(), label: z.string(), before: processPriceTermsSchema, after: processPriceTermsSchema,
});
export const processPriceCorrectionHistoryEntrySchema = z.object({
  correctionId: z.uuid(), version: z.number().int().positive(), recordedAt: z.iso.datetime(),
  reason: z.string(), beforeTotalWon: paymentMoneySchema, afterTotalWon: paymentMoneySchema,
  lines: z.array(processPriceCorrectionLineChangeSchema),
});
export const processPriceCorrectionContextSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), readOnly: z.literal(true),
  intake: z.object({ id: z.uuid(), intakeNo: z.string(), customerName: z.string() }),
  item: z.object({
    id: z.uuid(), itemName: z.string(), tagLabel: z.string().nullable(), tagColorCode: z.string().max(32).nullable().optional(),
    workState: z.string(), holdState: z.string(), custodyState: z.string(),
  }),
  expected: processPriceCorrectionExpectedSchema,
  lines: z.array(processPriceCorrectionLineSchema),
  history: z.array(processPriceCorrectionHistoryEntrySchema),
  payment: paymentIntakeSummarySchema,
  canCorrect: z.boolean(), blockedReason: z.string().nullable(),
});
export type ProcessPriceCorrectionContext = z.infer<typeof processPriceCorrectionContextSchema>;

export const processPriceCorrectionPreviewSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), readOnly: z.literal(true),
  intakeId: z.uuid(), itemId: z.uuid(), quoteHash: fingerprint,
  input: processPriceCorrectionPreviewRequestSchema,
  lines: z.array(processPriceCorrectionLineChangeSchema).min(1).max(11),
  beforeTotalWon: paymentMoneySchema, afterTotalWon: paymentMoneySchema,
  paymentBefore: paymentIntakeSummarySchema, paymentAfter: paymentIntakeSummarySchema,
});
export type ProcessPriceCorrectionPreview = z.infer<typeof processPriceCorrectionPreviewSchema>;

export const processPriceCorrectionResultSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), correctionId: z.uuid(), operationKey: z.string(),
  intakeId: z.uuid(), itemId: z.uuid(), version: z.number().int().positive(),
  itemUpdatedAt: z.iso.datetime(), recordedAt: z.iso.datetime(),
  beforeTotalWon: paymentMoneySchema, afterTotalWon: paymentMoneySchema, replayed: z.boolean(),
});
export type ProcessPriceCorrectionResult = z.infer<typeof processPriceCorrectionResultSchema>;
