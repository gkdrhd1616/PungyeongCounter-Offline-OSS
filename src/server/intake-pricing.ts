// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CreateIntakeInput } from "@/domain/intake-contracts";
import type { ProcessAdditionLineInput } from "@/domain/process-addition-contracts";
import type { QueryExecutor } from "@/server/database";
import { resolveLaundryMethods } from "@/device-core/pricing/laundry-method-read";
import { resolveIntakePaymentTiming } from "@/server/intake-payment-timing";
import { resolvePricingCatalogItems } from "@/device-core/pricing/catalog-read";
import {
  computeIntakePricing, processLine, requestDiscountRulePresets, resolveAdditionalProcess,
  type DiscountRuleV1, type IntakePricing, type PricingKernelOptions, type ResolvedIntakeProcessLine,
} from "@/device-core/pricing/kernel";

// WP4 PR6: the computation lives in the pure kernel and the discount fact queries in intake-discount-facts.ts; this
// module reads the catalog and calls the kernel, and keeps every export it had.
export {
  allocateFixedCheckoutDiscount, couponExclusionFromSavedRows, intakeDiscountKind,
  type IntakeDiscountKind, type IntakePricing, type ResolvedCreateItem, type ResolvedIntakeProcessLine,
} from "@/device-core/pricing/kernel";
export {
  intakeDiscountFactsReady, readIntakeDiscountKind, readItemDiscountBasis, recordIntakeDiscountFact, recordItemDiscountFact,
} from "@/server/intake-discount-facts";

/** Price only newly appended work, never the existing garment or its history. */
export async function resolveProcessAdditionPricing(
  transaction: QueryExecutor, storeId: string, lines: readonly ProcessAdditionLineInput[],
  savedDiscountBasisPoints: number, firstLineSeq: number,
): Promise<ResolvedIntakeProcessLine[]> {
  const catalogById = await resolvePricingCatalogItems(transaction, storeId, lines.flatMap(line => line.catalogItemId ? [line.catalogItemId] : []));
  const methodsById = await resolveLaundryMethods(transaction, storeId, lines.flatMap(line => line.laundryMethodId ? [line.laundryMethodId] : []), { initializeDefaults: false });
  return lines.map((line, index) => {
    const { price, ...identity } = line;
    if (price.mode !== "UNDECIDED") return resolveAdditionalProcess({ ...identity,
      ...(price.mode === "MANUAL" ? { manualPriceWon: price.amountWon } : {}),
    }, firstLineSeq + index, catalogById, methodsById, savedDiscountBasisPoints);
    const catalog = line.catalogItemId ? catalogById.get(line.catalogItemId) ?? null : null;
    const method = line.laundryMethodId ? methodsById.get(line.laundryMethodId) ?? null : null;
    const unknown = processLine({ input: identity, itemName: catalog?.itemName ?? method?.name ?? "추가 공정",
      catalog, method, paymentTiming: resolveIntakePaymentTiming(catalog, method, line.paymentTiming),
      effectiveListPriceWon: null, overrideSource: null, discountWon: null, finalPriceWon: null,
    }, firstLineSeq + index, "ADDITIONAL", line.clientLineId, line.label ?? method?.name ?? catalog?.itemName ?? "추가 공정", savedDiscountBasisPoints);
    return { ...unknown, manualPriceWon: null, priceStatus: "UNDECIDED", isStartingPrice: false };
  });
}

export async function resolveIntakePricing(
  transaction: QueryExecutor,
  storeId: string,
  input: Pick<CreateIntakeInput, "source" | "items" | "applyVisitDiscount" | "checkoutDiscountBasisPoints" | "checkoutFixedDiscountWon">,
  savedDiscountBasisPoints?: number,
  options: { initializeMethods?: boolean;
    /** 0.0.719: the stored rules staff chose (IntakeCore.create only). Given, the intake is priced from the rule list
     * [VISIT preset of the request, if any, ...these] and the result carries that list as `discountRules`. */
    chosenDiscountRules?: readonly DiscountRuleV1[] } & PricingKernelOptions = {},
): Promise<IntakePricing & { discountRules?: readonly DiscountRuleV1[] }> {
  const catalogIds = input.items.flatMap((item) => [
    ...(item.catalogItemId ? [item.catalogItemId] : []),
    ...(item.additionalProcesses?.flatMap((line) => line.catalogItemId ? [line.catalogItemId] : []) ?? []),
  ]);
  const catalogById = await resolvePricingCatalogItems(transaction, storeId, catalogIds);
  const methodIds = input.items.flatMap((item) => [
    ...(item.laundryMethodId ? [item.laundryMethodId] : []),
    ...(item.additionalProcesses?.flatMap((line) => line.laundryMethodId ? [line.laundryMethodId] : []) ?? []),
  ]);
  const methodsById = await resolveLaundryMethods(transaction, storeId, methodIds, {
    initializeDefaults: options.initializeMethods,
  });
  if (options.chosenDiscountRules === undefined) {
    return computeIntakePricing({ input, savedDiscountBasisPoints, options, catalogById, methodsById });
  }
  const { chosenDiscountRules, initializeMethods: _initializeMethods, ...kernelOptions } = options;
  void _initializeMethods;
  // The visit discount stays the request's applyVisitDiscount (WALK_IN), read from the same catalog as today.
  const discountRules = [...requestDiscountRulePresets({ ...input, checkoutDiscountBasisPoints: undefined,
    checkoutFixedDiscountWon: undefined }, catalogById), ...chosenDiscountRules];
  return { ...computeIntakePricing({ input, savedDiscountBasisPoints, options: kernelOptions, catalogById, methodsById,
    discountRules }), discountRules };
}

/**
 * S5 price ledger: on schema epoch 2 a changed price tuple needs a price operation head of the
 * same transaction (P7100). The intake create and the unposted edit write theirs here; every correction writes its own
 * operation row and the row's binder makes the head. An epoch 1 schema (a historical replay, an epoch 1 test chain) has
 * neither the head table nor the guard that needs it, so nothing is written there.
 * operationId (S6 B2): the central offline import names its head with a deterministic id, so the discount evidence it
 * writes later in the same transaction goes under it without a key lookup. Omitted: a fresh random id, as before.
 */
export async function recordPriceOperationHead(transaction: QueryExecutor, head: {
  storeId: string; intakeId: string; customerId: string; kind: "INTAKE_CREATE" | "UNPOSTED_EDIT"; operationKey: string;
  beforeVersion: number | null; afterVersion: number | null; operationId?: string;
}): Promise<boolean> {
  if ((await transaction.query<{ ready: boolean }>("SELECT to_regclass('public.price_operations') IS NOT NULL AS ready"))
    .rows[0]?.ready !== true) return false;
  await transaction.query(`INSERT INTO price_operations(store_id,operation_id,intake_id,customer_id,kind,operation_key,before_version,after_version)
    VALUES($1::uuid,COALESCE($8::uuid,gen_random_uuid()),$2::uuid,$3::uuid,$4,$5,$6,$7)`,
  [head.storeId, head.intakeId, head.customerId, head.kind, head.operationKey, head.beforeVersion, head.afterVersion,
    head.operationId ?? null]);
  return true;
}
