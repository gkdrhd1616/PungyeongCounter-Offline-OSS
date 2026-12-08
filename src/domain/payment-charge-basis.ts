// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";
import { z } from "zod";
import { paymentChargeBasisItemStateSchema, type PaymentChargeBasis, type PaymentChargeBasisBlockedReason,
  type PaymentChargeBasisInput, type PaymentChargeBasisItemEvidence, type PaymentChargeBasisItemInput,
  type PaymentChargeBasisProcessLineInput } from "@/domain/payment-charge-basis-contracts";
export * from "@/domain/payment-charge-basis-contracts";

const BLOCKED_REASON_ORDER: readonly PaymentChargeBasisBlockedReason[] = [
  "PAYMENT_HISTORY_UNCONFIRMED",
  "NEGATIVE_NET_RECORDED",
  "NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE",
  "LEGACY_UNPRICED_ITEM",
  "PRICE_BASIS_INCONSISTENT",
  "PRICE_SNAPSHOT_REVIEW_REQUIRED",
  "NO_ACTIVE_ITEMS",
];

function canonicalFingerprint(input: PaymentChargeBasisInput): string {
  const items = [...input.items]
    .sort((left, right) => left.itemSeq - right.itemSeq || left.itemId.localeCompare(right.itemId))
    .map((item) => ({
      itemId: item.itemId,
      itemSeq: item.itemSeq,
      legacyFinalPriceWon: item.legacyFinalPriceWon?.toString() ?? null,
      legacyPriceStatus: item.legacyPriceStatus,
      legacyIsStartingPrice: item.legacyIsStartingPrice,
      processLines: [...item.processLines]
        .sort((left, right) => left.lineSeq - right.lineSeq || left.processLineId.localeCompare(right.processLineId))
        .map((line) => ({
          processLineId: line.processLineId,
          lineSeq: line.lineSeq,
          role: line.role,
          label: line.label,
          priceRevision: line.priceRevision.toString(),
          listPriceWon: line.listPriceWon?.toString() ?? null,
          finalPriceWon: line.finalPriceWon?.toString() ?? null,
          priceStatus: line.priceStatus,
          isStartingPrice: line.isStartingPrice,
        })),
    }));
  return createHash("sha256").update(JSON.stringify({
    version: 1,
    storeId: input.storeId,
    intakeId: input.intakeId,
    customerId: input.customerId,
    serviceFeeWon: input.serviceFeeWon.toString(),
    items,
  })).digest("hex");
}

function hasDuplicate<T>(values: readonly T[]): boolean {
  return new Set(values).size !== values.length;
}

function processPriceStateIsInconsistent(line: PaymentChargeBasisProcessLineInput): boolean {
  const undecidedStatus = line.priceStatus === "UNDECIDED" || line.priceStatus === "UNKNOWN";
  if (line.priceStatus === null) return true;
  if (line.finalPriceWon === null) {
    return line.isStartingPrice || !undecidedStatus;
  }
  return undecidedStatus;
}

type LegacyPriceSnapshot = Pick<PaymentChargeBasisItemInput, "legacyPriceStatus" | "legacyIsStartingPrice" | "legacyFinalPriceWon">;

function legacyPriceStateIsInconsistent(item: LegacyPriceSnapshot): boolean {
  const undecidedStatus = item.legacyPriceStatus === null
    || item.legacyPriceStatus === "UNDECIDED"
    || item.legacyPriceStatus === "UNKNOWN";
  if (item.legacyFinalPriceWon === null) {
    return item.legacyIsStartingPrice !== true && !undecidedStatus;
  }
  return undecidedStatus;
}

function isProcessItemInconsistent(item: PaymentChargeBasisItemInput): boolean {
  const lineIds = item.processLines.map((line) => line.processLineId);
  const lineSeqs = item.processLines.map((line) => line.lineSeq);
  if (hasDuplicate(lineIds) || hasDuplicate(lineSeqs)) return true;
  if (item.processLines.some((line) => (
    !Number.isInteger(line.lineSeq) || line.lineSeq < 1 || line.priceRevision < 0n
    || line.listPriceWon !== null && line.listPriceWon < 0n
    || line.finalPriceWon !== null && line.finalPriceWon < 0n
    || (line.listPriceWon === null) !== (line.finalPriceWon === null)
    || processPriceStateIsInconsistent(line)
  ))) return true;
  const ordered = [...item.processLines].sort((left, right) => left.lineSeq - right.lineSeq);
  if (ordered[0]?.lineSeq !== 1
    || ordered[0]?.role !== "BASE"
    || ordered.some((line, index) => line.lineSeq !== index + 1 || (index > 0 && line.role !== "ADDITIONAL"))) {
    return true;
  }
  const allFinalPricesKnown = ordered.every((line) => line.finalPriceWon !== null);
  const expectedLegacyFinalPriceWon = allFinalPricesKnown
    ? ordered.reduce((sum, line) => sum + (line.finalPriceWon ?? 0n), 0n)
    : null;
  return item.legacyPriceStatus !== "MULTI_PROCESS"
    || item.legacyFinalPriceWon !== expectedLegacyFinalPriceWon
    || item.legacyIsStartingPrice !== ordered.some((line) => line.isStartingPrice);
}

function evidenceState(
  confirmedCount: number,
  undecidedCount: number,
  startingCount: number,
  reviewRequired: boolean,
): z.infer<typeof paymentChargeBasisItemStateSchema> {
  if (reviewRequired) return "REVIEW_REQUIRED";
  if (confirmedCount > 0 && (undecidedCount > 0 || startingCount > 0)) return "PARTIAL";
  if (confirmedCount > 0) return "CONFIRMED";
  if (startingCount > 0) return "STARTING_PRICE";
  return "UNDECIDED";
}

/**
 * An item kept as one item price (no process lines) whose price snapshot the basis cannot trust: it is review-required
 * (PRICE_BASIS_INCONSISTENT and PRICE_SNAPSHOT_REVIEW_REQUIRED).: the intake pricing preview
 * applies the same rule to the snapshot a save would keep, so the checkout offers an open-price 받음 only where the
 * ledger takes it. Pure.
 */
export function legacyPriceSnapshotReviewRequired(item: LegacyPriceSnapshot): boolean {
  return item.legacyPriceStatus === "MULTI_PROCESS"
    || item.legacyIsStartingPrice === null
    || legacyPriceStateIsInconsistent(item)
    || item.legacyFinalPriceWon !== null && item.legacyFinalPriceWon < 0n;
}

/**
 * Derives a read-only charge reference from already-recorded native facts.
 * It neither authorizes a collection nor writes a payment record.
 */
export function derivePaymentChargeBasis(input: PaymentChargeBasisInput): PaymentChargeBasis {
  const blocked = new Set<PaymentChargeBasisBlockedReason>();
  const itemIds = input.items.map((item) => item.itemId);
  const itemSeqs = input.items.map((item) => item.itemSeq);
  if (hasDuplicate(itemIds) || hasDuplicate(itemSeqs) || input.serviceFeeWon < 0n
    || input.intakeVersion < 0n || input.ledgerRevision < 0n
    || !Number.isInteger(input.paymentCount) || input.paymentCount < 0
    || !Number.isInteger(input.reversalCount) || input.reversalCount < 0) {
    blocked.add("PRICE_BASIS_INCONSISTENT");
  }

  let confirmedChargeWon = input.serviceFeeWon < 0n ? 0n : input.serviceFeeWon;
  let processItemCount = 0;
  let confirmedProcessCount = 0;
  let confirmedZeroProcessCount = 0;
  let undecidedProcessCount = 0;
  let startingPriceProcessCount = 0;
  let legacyConfirmedItemCount = 0;
  let legacyConfirmedZeroItemCount = 0;
  let legacyUnpricedItemCount = 0;
  let legacyStartingItemCount = 0;
  let legacyUncorrectableItemCount = 0;
  let ambiguousEvidenceCount = 0;
  const itemEvidence: PaymentChargeBasisItemEvidence[] = [];

  for (const item of [...input.items].sort((left, right) => left.itemSeq - right.itemSeq || left.itemId.localeCompare(right.itemId))) {
    if (item.processLines.length > 0) {
      processItemCount += 1;
      const reviewRequired = isProcessItemInconsistent(item);
      let itemConfirmedChargeWon = 0n;
      let itemConfirmedCount = 0;
      let itemConfirmedZeroCount = 0;
      let itemUndecidedCount = 0;
      let itemStartingCount = 0;
      for (const line of item.processLines) {
        if (line.isStartingPrice) {
          itemStartingCount += 1;
        } else if (line.finalPriceWon === null) {
          itemUndecidedCount += 1;
        } else {
          itemConfirmedCount += 1;
          if (line.finalPriceWon === 0n) itemConfirmedZeroCount += 1;
          if (!reviewRequired && line.finalPriceWon >= 0n) itemConfirmedChargeWon += line.finalPriceWon;
        }
      }
      confirmedProcessCount += itemConfirmedCount;
      confirmedZeroProcessCount += itemConfirmedZeroCount;
      undecidedProcessCount += itemUndecidedCount;
      startingPriceProcessCount += itemStartingCount;
      if (reviewRequired) {
        ambiguousEvidenceCount += 1;
        blocked.add("PRICE_BASIS_INCONSISTENT");
      } else {
        confirmedChargeWon += itemConfirmedChargeWon;
      }
      itemEvidence.push({
        itemId: item.itemId,
        itemSeq: item.itemSeq,
        source: "PROCESS_LINES",
        state: evidenceState(itemConfirmedCount, itemUndecidedCount, itemStartingCount, reviewRequired),
        confirmedChargeWon: itemConfirmedChargeWon.toString(),
        processLineIds: [...item.processLines]
          .sort((left, right) => left.lineSeq - right.lineSeq || left.processLineId.localeCompare(right.processLineId))
          .map((line) => line.processLineId),
        confirmedProcessCount: itemConfirmedCount,
        confirmedZeroProcessCount: itemConfirmedZeroCount,
        undecidedProcessCount: itemUndecidedCount,
        startingPriceProcessCount: itemStartingCount,
        reviewRequired,
      });
      continue;
    }

    const reviewRequired = legacyPriceSnapshotReviewRequired(item);
    let legacyState: z.infer<typeof paymentChargeBasisItemStateSchema>;
    let itemConfirmedChargeWon = 0n;
    if (item.legacyIsStartingPrice === true) {
      legacyStartingItemCount += 1;
      legacyUncorrectableItemCount += 1;
      legacyState = "STARTING_PRICE";
      blocked.add("PRICE_SNAPSHOT_REVIEW_REQUIRED");
    } else if (item.legacyFinalPriceWon === null) {
      legacyUnpricedItemCount += 1;
      legacyUncorrectableItemCount += 1;
      legacyState = "UNDECIDED";
      blocked.add("LEGACY_UNPRICED_ITEM");
    } else if (!reviewRequired) {
      legacyConfirmedItemCount += 1;
      if (item.legacyFinalPriceWon === 0n) legacyConfirmedZeroItemCount += 1;
      itemConfirmedChargeWon = item.legacyFinalPriceWon;
      confirmedChargeWon += itemConfirmedChargeWon;
      legacyState = "CONFIRMED";
    } else {
      legacyState = "REVIEW_REQUIRED";
    }
    if (reviewRequired) {
      ambiguousEvidenceCount += 1;
      if (item.legacyIsStartingPrice !== true && item.legacyFinalPriceWon !== null) {
        legacyUncorrectableItemCount += 1;
      }
      blocked.add("PRICE_BASIS_INCONSISTENT");
      blocked.add("PRICE_SNAPSHOT_REVIEW_REQUIRED");
      legacyState = "REVIEW_REQUIRED";
      itemConfirmedChargeWon = 0n;
    }
    itemEvidence.push({
      itemId: item.itemId,
      itemSeq: item.itemSeq,
      source: "LEGACY_SNAPSHOT",
      state: legacyState,
      confirmedChargeWon: itemConfirmedChargeWon.toString(),
      processLineIds: [],
      confirmedProcessCount: 0,
      confirmedZeroProcessCount: 0,
      undecidedProcessCount: 0,
      startingPriceProcessCount: 0,
      reviewRequired,
    });
  }

  if (input.items.length === 0) blocked.add("NO_ACTIVE_ITEMS");
  const historyCoverageConfirmed = input.historyCoverageConfirmed && input.paymentCount > 0;
  if (!historyCoverageConfirmed) blocked.add("PAYMENT_HISTORY_UNCONFIRMED");
  if (input.netRecordedWon < 0n) blocked.add("NEGATIVE_NET_RECORDED");
  if (input.netRecordedWon > confirmedChargeWon) blocked.add("NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE");

  const arithmeticRemainingWon = confirmedChargeWon > input.netRecordedWon
    ? confirmedChargeWon - input.netRecordedWon
    : 0n;
  const blockedReasons = BLOCKED_REASON_ORDER.filter((reason) => blocked.has(reason));
  const referenceCapacityWon = blockedReasons.length === 0 ? arithmeticRemainingWon.toString() : null;

  return {
    scope: "COUNTER_NATIVE",
    readOnly: true,
    storeId: input.storeId,
    intakeId: input.intakeId,
    customerId: input.customerId,
    intakeVersion: input.intakeVersion.toString(),
    serviceFeeWon: (input.serviceFeeWon < 0n ? 0n : input.serviceFeeWon).toString(),
    confirmedChargeWon: confirmedChargeWon.toString(),
    netRecordedWon: input.netRecordedWon.toString(),
    arithmeticRemainingWon: arithmeticRemainingWon.toString(),
    referenceCapacityWon,
    historyCoverageConfirmed,
    ledgerRevision: (input.ledgerRevision < 0n ? 0n : input.ledgerRevision).toString(),
    paymentCount: Math.max(0, input.paymentCount),
    reversalCount: Math.max(0, input.reversalCount),
    activeItemCount: input.items.length,
    processItemCount,
    legacyItemCount: input.items.length - processItemCount,
    confirmedProcessCount,
    confirmedZeroProcessCount,
    undecidedProcessCount,
    startingPriceProcessCount,
    legacyConfirmedItemCount,
    legacyConfirmedZeroItemCount,
    legacyUnpricedItemCount,
    legacyStartingItemCount,
    legacyUncorrectableItemCount,
    ambiguousEvidenceCount,
    hasUndecidedPrice: undecidedProcessCount > 0 || legacyUnpricedItemCount > 0,
    hasStartingPrice: startingPriceProcessCount > 0 || legacyStartingItemCount > 0,
    chargeBasisFingerprint: canonicalFingerprint(input),
    fullPriceFingerprint: input.fullPriceFingerprint,
    canUseConfirmedPortion: referenceCapacityWon !== null && BigInt(referenceCapacityWon) > 0n,
    blockedReasons,
    items: itemEvidence,
  };
}
