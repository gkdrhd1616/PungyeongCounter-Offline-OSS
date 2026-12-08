// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { paymentIntakeSummarySchema, paymentMoneySchema } from "@/domain/payment-contracts";
import { processPriceCorrectionExpectedSchema, processPriceTermsSchema } from "@/domain/process-price-correction-contracts";
import { paymentTimingSchema } from "@/domain/payment-timing";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const money = z.number().int().nonnegative().max(2_147_483_647);
export const processAdditionExpectedSchema = processPriceCorrectionExpectedSchema;
export const processAdditionPriceSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("CATALOG_OR_METHOD") }).strict(),
  z.object({ mode: z.literal("MANUAL"), amountWon: money.max(10_000_000) }).strict(),
  z.object({ mode: z.literal("UNDECIDED") }).strict(),
]);
export const processAdditionLineInputSchema = z.object({
  clientLineId: z.uuid(), catalogItemId: z.string().trim().min(1).max(300).optional(),
  laundryMethodId: z.string().trim().min(1).max(200).optional(),
  paymentTiming: paymentTimingSchema.optional(),
  label: z.string().trim().min(1).max(200).optional(), price: processAdditionPriceSchema,
}).strict().refine(value => value.catalogItemId !== undefined || value.laundryMethodId !== undefined,
  "추가할 가격표 공정 또는 세탁방법을 선택해 주세요.");
export const processAdditionPreviewRequestSchema = z.object({
  expected: processAdditionExpectedSchema,
  lines: z.array(processAdditionLineInputSchema).min(1).max(10).refine(
    lines => new Set(lines.map(line => line.clientLineId.toLowerCase())).size === lines.length,
    "같은 추가 공정을 두 번 보낼 수 없습니다.",
  ), reason: z.string().trim().min(1, "공정 추가 사유를 입력해 주세요.").max(500),
}).strict();
export const processAdditionRequestSchema = processAdditionPreviewRequestSchema.extend({
  operationKey: z.string().min(8).max(200).regex(/^[A-Za-z0-9._:-]+$/), quoteHash: fingerprint,
}).strict();

// Nullable totals retain the existing global price contract. These separate
// known amounts keep already priced lines visible when another line is unknown.
export const processAdditionItemTotalsSchema = z.object({
  productGroupLabel: z.string().optional(),
  listPriceWon: money.nullable(), discountWon: money.nullable(), finalPriceWon: money.nullable(),
  isStartingPrice: z.boolean(), knownSubtotalWon: paymentMoneySchema,
  knownDiscountWon: paymentMoneySchema, knownFinalWon: paymentMoneySchema,
}).strict();
export const processAdditionExistingLineSchema = z.object({
  processLineId: z.uuid().nullable(), lineSeq: z.number().int().min(1).max(11), role: z.enum(["BASE", "ADDITIONAL"]),
  label: z.string(), catalogItemName: z.string().nullable(), laundryMethodName: z.string().nullable(),
  source: z.enum(["NATIVE_PROCESS", "ORIGINAL_ITEM_SNAPSHOT"]), virtual: z.boolean(),
  original: processPriceTermsSchema, current: processPriceTermsSchema, priceRevision: paymentMoneySchema,
  paymentTiming: paymentTimingSchema.nullable().optional(),
}).strict();
export const processAdditionQuotedLineSchema = z.object({
  clientLineId: z.uuid(), label: z.string(), catalogItemId: z.string().nullable(), catalogItemName: z.string().nullable(),
  laundryMethodId: z.string().nullable(), laundryMethodName: z.string().nullable(), terms: processPriceTermsSchema,
  paymentTiming: paymentTimingSchema.nullable().optional(),
}).strict();
export const processAdditionSavedLineSchema = processAdditionQuotedLineSchema.extend({
  processLineId: z.uuid(), lineSeq: z.number().int().min(2).max(11),
}).strict();
export const processAdditionHistoryEntrySchema = z.object({
  additionId: z.uuid(), version: z.number().int().positive(), recordedAt: z.iso.datetime(), reason: z.string(),
  beforeTotalWon: paymentMoneySchema, afterTotalWon: paymentMoneySchema, createdBase: z.boolean(),
  beforePricingComplete: z.boolean(), afterPricingComplete: z.boolean(),
  beforePricingHasStartingPrice: z.boolean(), afterPricingHasStartingPrice: z.boolean(),
  beforeItem: processAdditionItemTotalsSchema, afterItem: processAdditionItemTotalsSchema,
  lines: z.array(processAdditionSavedLineSchema).min(1).max(10),
}).strict();
export const processAdditionContextSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), readOnly: z.literal(true),
  intake: z.object({ id: z.uuid(), intakeNo: z.string(), customerName: z.string(), discountBasisPoints: z.number().int().min(0).max(10_000) }).strict(),
  item: z.object({ id: z.uuid(), itemName: z.string(), tagLabel: z.string().nullable(), tagColorCode: z.string().max(32).nullable().optional(), workState: z.string(), holdState: z.string(), custodyState: z.string() }).strict(),
  expected: processAdditionExpectedSchema, lines: z.array(processAdditionExistingLineSchema).min(1).max(11),
  history: z.array(processAdditionHistoryEntrySchema), payment: paymentIntakeSummarySchema,
  itemTotals: processAdditionItemTotalsSchema, availableSlots: z.number().int().min(0).max(10),
  canAdd: z.boolean(), blockedReason: z.string().nullable(),
  catalogItems: z.array(z.object({ id: z.string(), itemName: z.string(), listPriceWon: money.nullable(), isStartingPrice: z.boolean(), isActive: z.boolean() }).strict()),
  laundryMethods: z.array(z.object({ id: z.string(), name: z.string(), pricingMode: z.enum(["BASE", "REPLACE"]), defaultPriceWon: money.nullable(), isActive: z.boolean() }).strict()),
}).strict();
export const processAdditionPreviewSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), readOnly: z.literal(true), intakeId: z.uuid(), itemId: z.uuid(),
  quoteHash: fingerprint, input: processAdditionPreviewRequestSchema,
  lines: z.array(processAdditionQuotedLineSchema).min(1).max(10),
  beforeItem: processAdditionItemTotalsSchema, afterItem: processAdditionItemTotalsSchema,
  beforeTotalWon: paymentMoneySchema, afterTotalWon: paymentMoneySchema,
  paymentBefore: paymentIntakeSummarySchema, paymentAfter: paymentIntakeSummarySchema,
}).strict();
export const processAdditionResultSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), additionId: z.uuid(), operationKey: z.string(), intakeId: z.uuid(), itemId: z.uuid(),
  version: z.number().int().positive(), itemUpdatedAt: z.iso.datetime(), recordedAt: z.iso.datetime(),
  beforeTotalWon: paymentMoneySchema, afterTotalWon: paymentMoneySchema, createdBase: z.boolean(),
  beforePricingComplete: z.boolean(), afterPricingComplete: z.boolean(),
  beforePricingHasStartingPrice: z.boolean(), afterPricingHasStartingPrice: z.boolean(),
  beforeItem: processAdditionItemTotalsSchema, afterItem: processAdditionItemTotalsSchema,
  addedLines: z.array(processAdditionSavedLineSchema).min(1).max(10), replayed: z.boolean(),
}).strict();

export type ProcessAdditionExpected = z.infer<typeof processAdditionExpectedSchema>;
export type ProcessAdditionPrice = z.infer<typeof processAdditionPriceSchema>;
export type ProcessAdditionLineInput = z.infer<typeof processAdditionLineInputSchema>;
export type ProcessAdditionPreviewRequest = z.infer<typeof processAdditionPreviewRequestSchema>;
export type ProcessAdditionRequest = z.infer<typeof processAdditionRequestSchema>;
export type ProcessAdditionItemTotals = z.infer<typeof processAdditionItemTotalsSchema>;
export type ProcessAdditionExistingLine = z.infer<typeof processAdditionExistingLineSchema>;
export type ProcessAdditionQuotedLine = z.infer<typeof processAdditionQuotedLineSchema>;
export type ProcessAdditionSavedLine = z.infer<typeof processAdditionSavedLineSchema>;
export type ProcessAdditionHistoryEntry = z.infer<typeof processAdditionHistoryEntrySchema>;
export type ProcessAdditionContext = z.infer<typeof processAdditionContextSchema>;
export type ProcessAdditionPreview = z.infer<typeof processAdditionPreviewSchema>;
export type ProcessAdditionResult = z.infer<typeof processAdditionResultSchema>;
