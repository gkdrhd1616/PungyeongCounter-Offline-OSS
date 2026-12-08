// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  intakeEffectivePricingSchema,
  intakeEffectiveChargeLineSchema,
  type IntakeEffectivePricing,
} from "@/domain/intake-effective-pricing";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";

/**
 * Uses the caller's transaction and trusted runtime store. Null means legacy
 * pricing; it never means a present group could be safely priced as an item.
 */
export async function readIntakeEffectivePricing(
  transaction: QueryExecutor,
  storeId: string,
  intakeId: string,
  additionalCancelledItemIds: readonly string[] = [],
): Promise<IntakeEffectivePricing | null> {
  const capability = (await transaction.query<{ groups_ready: boolean; effective_price_ready: boolean }>(
    `SELECT to_regclass('public.native_intake_product_groups') IS NOT NULL AS groups_ready,
       to_regprocedure('native_intake_effective_price(uuid,uuid,uuid[])') IS NOT NULL AS effective_price_ready`,
  )).rows[0];
  if (!capability?.groups_ready) return null;
  const groups = (await transaction.query<{ group_id: string }>(
    `SELECT product_group.id AS group_id
     FROM native_intake_product_groups product_group
     WHERE product_group.store_id=$1::uuid AND product_group.intake_id=$2::uuid
     ORDER BY product_group.group_sequence,product_group.id`,
    [storeId, intakeId],
  )).rows;
  if (groups.length === 0) return null;
  if (!capability.effective_price_ready) {
    throw new IntakeServiceError("PRODUCT_GROUP_EFFECTIVE_PRICE_NOT_READY", "세트 접수의 유효 가격 읽기 준비가 필요합니다.", 503);
  }
  const binding = (await transaction.query<{ has_effective_groups: boolean }>(
    "SELECT native_intake_has_effective_product_groups($1::uuid,$2::uuid) AS has_effective_groups",
    [storeId, intakeId],
  )).rows[0];
  // 037 comparison fixtures have no operational BASE bindings. 047 separately
  // requires complete binding coverage before any group write can commit.
  if (!binding?.has_effective_groups) return null;
  const result = (await transaction.query<{ effective_price: unknown }>(
    "SELECT native_intake_effective_price($1::uuid,$2::uuid,$3::uuid[]) AS effective_price",
    [storeId, intakeId, [...additionalCancelledItemIds]],
  )).rows[0]?.effective_price;
  return parsePublicIntakeEffectivePricing(result);
}

/** Maps trusted SQL evidence only; never accepts a client's price projection. */
export function parsePublicIntakeEffectivePricing(result: unknown): IntakeEffectivePricing {
  // Select fields explicitly: SQL's groups contains private audit/allocation evidence.
  const raw = result !== null && typeof result === "object" && !Array.isArray(result)
    ? result as Record<string, unknown> : {};
  const publicGroups = Array.isArray(raw.groups) ? raw.groups.map((group: unknown) => {
    if (group === null || typeof group !== "object" || Array.isArray(group)) return group;
    const source = group as Record<string, unknown>;
    return {
      groupId: source.groupId,
      label: source.label,
      componentItemIds: source.componentItemIds,
      activeItemIds: source.activeItemIds,
      basePricingMode: source.basePricingMode,
    };
  }) : raw.groups;
  const parsed = intakeEffectivePricingSchema.safeParse({
    version: raw.version,
    activeItemCount: raw.activeItemCount,
    subtotalWon: raw.subtotalWon,
    discountWon: raw.discountWon,
    serviceFeeWon: raw.serviceFeeWon,
    totalWon: raw.totalWon,
    confirmedChargeWon: raw.confirmedChargeWon,
    undecidedChargeCount: raw.undecidedChargeCount,
    pricingComplete: raw.pricingComplete,
    hasStartingPrice: raw.hasStartingPrice,
    lines: Array.isArray(raw.lines) ? raw.lines.map((line: unknown) => {
      if (line === null || typeof line !== "object" || Array.isArray(line)) return line;
      const source = line as Record<string, unknown>;
      return Object.fromEntries(Object.keys(intakeEffectiveChargeLineSchema.shape).map((key) => [key, source[key]]));
    }) : raw.lines,
    groups: publicGroups,
  });
  if (!parsed.success) {
    throw new IntakeServiceError("PRODUCT_GROUP_EFFECTIVE_PRICE_DATA_INVALID", "세트 접수의 유효 가격 근거를 확인해야 합니다.", 503);
  }
  return parsed.data;
}
