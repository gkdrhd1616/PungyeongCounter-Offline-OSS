// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { LaundryMethod } from "@/domain/laundry-method-contracts";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";

export type MethodRow = {
  id: string;
  code: string;
  name: string;
  kind: LaundryMethod["kind"];
  pricing_mode: LaundryMethod["pricingMode"];
  default_price_won: number | string | null;
  price_rate_percent: number | string | null;
  sort_order: number | string;
  is_active: boolean;
  is_system_default: boolean;
  revision: number | string;
  updated_at: Date | string;
};

// 다림질 is the seventh system default, an ordinary method at 60% of the product price.
// The others start with no rate (100%), so their amounts do not change. A store that already has its own method named
// 다림질 keeps it and gets no second one (the insert skips any name or code conflict).
const DEFAULT_METHODS = [
  { code: "UNSPECIFIED", name: "방법 미정", kind: "CLEANING", pricingMode: "BASE", sortOrder: 1, priceRatePercent: null },
  { code: "DRY", name: "드라이", kind: "CLEANING", pricingMode: "BASE", sortOrder: 2, priceRatePercent: null },
  { code: "WATER", name: "물세탁", kind: "CLEANING", pricingMode: "BASE", sortOrder: 3, priceRatePercent: null },
  { code: "SHIRT", name: "와이셔츠", kind: "CLEANING", pricingMode: "BASE", sortOrder: 4, priceRatePercent: null },
  { code: "SPECIAL", name: "특수세탁", kind: "CLEANING", pricingMode: "BASE", sortOrder: 5, priceRatePercent: null },
  { code: "REPAIR", name: "수선", kind: "REPAIR", pricingMode: "REPLACE", sortOrder: 6, priceRatePercent: null },
  { code: "PRESS", name: "다림질", kind: "CLEANING", pricingMode: "BASE", sortOrder: 7, priceRatePercent: 60 },
] as const;

/** The number of system default methods a new store gets (7 with 다림질). */
export const DEFAULT_LAUNDRY_METHOD_COUNT = DEFAULT_METHODS.length;
/**
 * The rate each system default method that can take one starts with, by code (null = 100%). Repair keeps its own
 * replacement price and 방법 미정 names no work, so neither is listed. The first HQ default book carries these.
 */
export const DEFAULT_METHOD_PRICE_RATES: ReadonlyArray<{ code: string; priceRatePercent: number | null }> = DEFAULT_METHODS
  .filter((method) => method.kind === "CLEANING" && method.code !== "UNSPECIFIED")
  .map((method) => ({ code: method.code, priceRatePercent: method.priceRatePercent }));
/**
 * The counts a store prepared from these defaults may hold before any staff edit: 7, or 6 for a workspace prepared
 * before 다림질 became a default (the release it was prepared with created six).
 */
export const PREPARED_LAUNDRY_METHOD_COUNTS: readonly number[] = [DEFAULT_METHODS.length - 1, DEFAULT_METHODS.length];

export function toMethod(row: MethodRow): LaundryMethod {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    pricingMode: row.pricing_mode,
    defaultPriceWon: row.default_price_won === null ? null : Number(row.default_price_won),
    priceRatePercent: row.price_rate_percent === null || row.price_rate_percent === undefined ? null : Number(row.price_rate_percent),
    sortOrder: Number(row.sort_order),
    isActive: row.is_active,
    isSystemDefault: row.is_system_default,
    revision: Number(row.revision),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

// The rate column comes with e2-0015, after the baseline. Read through the row's JSON (as other post-baseline columns
// are), a database without the step reads no rate (100%), so every amount stays as it was. Used in a FROM or RETURNING
// of laundry_methods without an alias.
export const METHOD_SELECT = `
  id, code, name, kind, pricing_mode, default_price_won,
  (to_jsonb(laundry_methods)->>'price_rate_percent')::integer AS price_rate_percent,
  sort_order, is_active, is_system_default, revision, updated_at`;

/** Whether this database holds e2-0015's method price rate column (a database without the step cannot keep a rate). */
export async function hasMethodPriceRateColumn(queryable: QueryExecutor): Promise<boolean> {
  const row = (await queryable.query<{ present: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public.laundry_methods'::regclass
       AND a.attname = 'price_rate_percent' AND a.attnum > 0 AND NOT a.attisdropped) AS present`,
  )).rows[0];
  return row?.present === true;
}

export async function ensureDefaultLaundryMethods(
  queryable: QueryExecutor,
  storeId: string,
): Promise<void> {
  // 다림질 is a default together with its 60% rate. A database without e2-0015 cannot keep that rate, so it keeps the
  // six earlier defaults (PREPARED_LAUNDRY_METHOD_COUNTS) instead of a 다림질 priced at 100%; the step's database adds it.
  const rateColumn = await hasMethodPriceRateColumn(queryable);
  for (const method of DEFAULT_METHODS) {
    if (!rateColumn && method.priceRatePercent !== null) continue;
    // Any conflict (the code, the store's own method of the same name, or the id) leaves the existing row untouched.
    await queryable.query(
      `INSERT INTO laundry_methods (
         id, store_id, code, name, kind, pricing_mode, sort_order, is_system_default${rateColumn ? ", price_rate_percent" : ""}
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, true${rateColumn ? ", $8" : ""})
       ON CONFLICT DO NOTHING`,
      [
        `method:${storeId}:${method.code}`,
        storeId,
        method.code,
        method.name,
        method.kind,
        method.pricingMode,
        method.sortOrder,
        ...(rateColumn ? [method.priceRatePercent] : []),
      ],
    );
  }
}

export async function resolveLaundryMethods(
  queryable: QueryExecutor,
  storeId: string,
  methodIds: string[],
  options: { initializeDefaults?: boolean } = {},
): Promise<Map<string, LaundryMethod>> {
  const uniqueIds = [...new Set(methodIds)];
  if (uniqueIds.length === 0) return new Map();
  if (options.initializeDefaults !== false) await ensureDefaultLaundryMethods(queryable, storeId);
  const result = await queryable.query<MethodRow>(
    `SELECT ${METHOD_SELECT}
     FROM laundry_methods
     WHERE store_id = $1 AND id = ANY($2::text[])`,
    [storeId, uniqueIds],
  );
  const methods = new Map(result.rows.map((row) => [row.id, toMethod(row)]));
  for (const id of uniqueIds) {
    const method = methods.get(id);
    if (!method) throw new IntakeServiceError("LAUNDRY_METHOD_NOT_FOUND", "선택한 세탁방법을 찾을 수 없습니다.", 400);
    if (!method.isActive) throw new IntakeServiceError("LAUNDRY_METHOD_INACTIVE", `${method.name} 방법은 현재 접수에 사용할 수 없습니다.`, 409);
  }
  return methods;
}
