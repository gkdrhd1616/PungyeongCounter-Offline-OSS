// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { QueryExecutor } from "@/server/database";
import type { IntakeDiscountKind } from "@/device-core/pricing/kernel";

// Goal 3 (migration 056): the database reads and append-only writes of the intake discount facts (WP4 PR6).
// src/server/intake-pricing.ts re-exports them.

/** Whether migration 056 is present. Older schemas (partial test chains, a database before 056) keep the 0.0.619 paths. */
export async function intakeDiscountFactsReady(transaction: QueryExecutor): Promise<boolean> {
  return (await transaction.query<{ ready: boolean }>(`SELECT to_regclass('public.native_intake_discount_facts') IS NOT NULL
    AND to_regclass('public.native_intake_item_discount_facts') IS NOT NULL
    AND to_regprocedure('public.native_intake_item_discount_basis(uuid,uuid,uuid)') IS NOT NULL AS ready`)).rows[0]?.ready === true;
}

/** The recorded kind, or null for an intake without a fact (created before 056, or an offline device-local replay). */
export async function readIntakeDiscountKind(
  transaction: QueryExecutor, storeId: string, intakeId: string,
): Promise<IntakeDiscountKind | null> {
  if (!await intakeDiscountFactsReady(transaction)) return null;
  return (await transaction.query<{ discount_kind: IntakeDiscountKind }>(
    "SELECT discount_kind FROM native_intake_discount_facts WHERE store_id=$1::uuid AND intake_id=$2::uuid",
    [storeId, intakeId])).rows[0]?.discount_kind ?? null;
}

/** The rate the item was priced with at creation from the facts alone, or null when no lossless fact exists. */
export async function readItemDiscountBasis(
  transaction: QueryExecutor, storeId: string, intakeId: string, itemId: string,
): Promise<number | null> {
  if (!await intakeDiscountFactsReady(transaction)) return null;
  const value = (await transaction.query<{ basis: number | string | null }>(
    "SELECT native_intake_item_discount_basis($1::uuid,$2::uuid,$3::uuid) AS basis", [storeId, intakeId, itemId])).rows[0]?.basis;
  return value === null || value === undefined ? null : Number(value);
}

/** Append-only; the 056 guard allows the intake fact only inside the intake's creation transaction. */
export async function recordIntakeDiscountFact(
  transaction: QueryExecutor, storeId: string, intakeId: string, kind: IntakeDiscountKind, discountBasisPoints: number,
  recordedBy: "NATIVE_CREATE" | "OFFLINE_CENTRAL",
): Promise<void> {
  await transaction.query(`INSERT INTO native_intake_discount_facts (store_id,intake_id,discount_kind,discount_basis_points,recorded_by)
    VALUES ($1::uuid,$2::uuid,$3,$4,$5)`, [storeId, intakeId, kind, discountBasisPoints, recordedBy]);
}

/** Append-only; only for a percent coupon intake, after the item row was inserted or updated in this transaction. */
export async function recordItemDiscountFact(
  transaction: QueryExecutor, storeId: string, intakeId: string, itemId: string, catalogItemId: string | null,
  couponExcluded: boolean, reason: "CREATE" | "ADD_ITEM" | "PRODUCT_CHANGE" | "OFFLINE_CENTRAL",
): Promise<void> {
  await transaction.query(`INSERT INTO native_intake_item_discount_facts (store_id,intake_id,item_id,fact_seq,catalog_item_id,coupon_excluded,reason)
    SELECT $1::uuid,$2::uuid,$3::uuid,COALESCE(max(fact_seq),0)+1,$4::text,$5::boolean,$6::text FROM native_intake_item_discount_facts
    WHERE store_id=$1::uuid AND item_id=$3::uuid`, [storeId, intakeId, itemId, catalogItemId, couponExcluded, reason]);
}
