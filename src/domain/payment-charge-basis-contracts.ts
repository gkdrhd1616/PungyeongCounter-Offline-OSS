// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { paymentMoneySchema, paymentSignedMoneySchema } from "@/domain/payment-contracts";
import { intakeEffectivePricingSchema } from "@/domain/intake-effective-pricing";

export type PaymentChargeBasisProcessLineInput = {
  processLineId: string;
  lineSeq: number;
  role: "BASE" | "ADDITIONAL";
  label: string;
  priceRevision: bigint;
  listPriceWon: bigint | null;
  finalPriceWon: bigint | null;
  priceStatus: string | null;
  isStartingPrice: boolean;
};

export type PaymentChargeBasisItemInput = {
  itemId: string;
  itemSeq: number;
  legacyFinalPriceWon: bigint | null;
  legacyPriceStatus: string | null;
  legacyIsStartingPrice: boolean | null;
  processLines: readonly PaymentChargeBasisProcessLineInput[];
};

export type PaymentChargeBasisInput = {
  storeId: string;
  intakeId: string;
  customerId: string;
  intakeVersion: bigint;
  serviceFeeWon: bigint;
  fullPriceFingerprint: string;
  items: readonly PaymentChargeBasisItemInput[];
  netRecordedWon: bigint;
  historyCoverageConfirmed: boolean;
  ledgerRevision: bigint;
  paymentCount: number;
  reversalCount: number;
};

export const paymentChargeBasisBlockedReasonSchema = z.enum([
  "PAYMENT_HISTORY_UNCONFIRMED",
  "NEGATIVE_NET_RECORDED",
  "NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE",
  "LEGACY_UNPRICED_ITEM",
  "PRICE_BASIS_INCONSISTENT",
  "PRICE_SNAPSHOT_REVIEW_REQUIRED",
  "NO_ACTIVE_ITEMS",
]);
export type PaymentChargeBasisBlockedReason = z.infer<typeof paymentChargeBasisBlockedReasonSchema>;

export const paymentChargeBasisItemStateSchema = z.enum([
  "CONFIRMED",
  "PARTIAL",
  "UNDECIDED",
  "STARTING_PRICE",
  "REVIEW_REQUIRED",
]);

export const paymentChargeBasisItemEvidenceSchema = z.object({
  itemId: z.uuid(),
  itemSeq: z.number().int().positive(),
  source: z.enum(["PROCESS_LINES", "LEGACY_SNAPSHOT", "PRODUCT_GROUP_COMPONENT"]),
  state: paymentChargeBasisItemStateSchema,
  confirmedChargeWon: paymentMoneySchema.nullable(),
  productGroupId: z.uuid().optional(),
  includedInGroup: z.boolean().optional(),
  processLineIds: z.array(z.uuid()),
  confirmedProcessCount: z.number().int().nonnegative(),
  confirmedZeroProcessCount: z.number().int().nonnegative(),
  undecidedProcessCount: z.number().int().nonnegative(),
  startingPriceProcessCount: z.number().int().nonnegative(),
  reviewRequired: z.boolean(),
}).strict();
export type PaymentChargeBasisItemEvidence = z.infer<typeof paymentChargeBasisItemEvidenceSchema>;

const paymentFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const paymentChargeBasisSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  storeId: z.uuid(),
  intakeId: z.uuid(),
  customerId: z.uuid(),
  intakeVersion: paymentMoneySchema,
  serviceFeeWon: paymentMoneySchema,
  confirmedChargeWon: paymentMoneySchema,
  netRecordedWon: paymentSignedMoneySchema,
  arithmeticRemainingWon: paymentMoneySchema,
  referenceCapacityWon: paymentMoneySchema.nullable(),
  historyCoverageConfirmed: z.boolean(),
  ledgerRevision: paymentMoneySchema,
  paymentCount: z.number().int().nonnegative(),
  reversalCount: z.number().int().nonnegative(),
  activeItemCount: z.number().int().nonnegative(),
  processItemCount: z.number().int().nonnegative(),
  legacyItemCount: z.number().int().nonnegative(),
  confirmedProcessCount: z.number().int().nonnegative(),
  confirmedZeroProcessCount: z.number().int().nonnegative(),
  undecidedProcessCount: z.number().int().nonnegative(),
  startingPriceProcessCount: z.number().int().nonnegative(),
  legacyConfirmedItemCount: z.number().int().nonnegative(),
  legacyConfirmedZeroItemCount: z.number().int().nonnegative(),
  legacyUnpricedItemCount: z.number().int().nonnegative(),
  legacyStartingItemCount: z.number().int().nonnegative(),
  legacyUncorrectableItemCount: z.number().int().nonnegative(),
  ambiguousEvidenceCount: z.number().int().nonnegative(),
  hasUndecidedPrice: z.boolean(),
  hasStartingPrice: z.boolean(),
  chargeBasisFingerprint: paymentFingerprintSchema,
  fullPriceFingerprint: paymentFingerprintSchema,
  canUseConfirmedPortion: z.boolean(),
  blockedReasons: z.array(paymentChargeBasisBlockedReasonSchema),
  items: z.array(paymentChargeBasisItemEvidenceSchema),
  effectivePricing: intakeEffectivePricingSchema.optional(),
}).strict();
export type PaymentChargeBasis = z.infer<typeof paymentChargeBasisSchema>;

/**
 * The blockers that still stop a confirmed-portion 받음 on an intake whose price is still open (an undecided or starting
 * price remains). D④ (11-29): the money actually received is recorded in full, so
 * 'net exceeds confirmed' does not block. (가): a plain 부터 catalog price kept as one item
 * price (no process lines) is an open price like a 부터 process line, so its snapshot review does not block either, while
 * The price basis is consistent. An item kept as one item
 * price with no price at all (LEGACY_UNPRICED_ITEM) is an undecided price taken the same way, again only while the basis
 * is consistent. An inconsistent basis (PRICE_BASIS_INCONSISTENT, which every reviewed snapshot also carries) and every
 * other blocker still block. The server, the payment form and the database guard (validate_native_confirmed_portion_payment,
 * e2-0011) apply the same rule. Pure.
 */
export function openPriceReceiptBlockers(blockedReasons: readonly PaymentChargeBasisBlockedReason[]): PaymentChargeBasisBlockedReason[] {
  const consistent = !blockedReasons.includes("PRICE_BASIS_INCONSISTENT");
  return blockedReasons.filter((reason) => reason !== "NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE"
    && !(consistent && (reason === "PRICE_SNAPSHOT_REVIEW_REQUIRED" || reason === "LEGACY_UNPRICED_ITEM")));
}
