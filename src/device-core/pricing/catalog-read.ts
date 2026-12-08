// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { PriceCatalogItem } from "@/domain/price-catalog-contracts";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { resolvePaymentTiming, type PaymentTiming } from "@/domain/payment-timing";

type VersionRow = {
  id: string;
  version_key: string;
  source_file_name: string;
  source_sha256: string;
  visit_discount_basis_points: number | string;
  pickup_delivery_roundtrip_fee_won: number | string;
  surcharge_combination: string;
};

export type ItemRow = {
  id: string;
  catalog_version_id: string;
  item_name: string;
  category: string;
  base_item_name: string;
  base_price_won: number | string;
  surcharge_won: number | string;
  list_price_won: number | string;
  source_list_price_won: number | string;
  price_status: string;
  is_starting_price: boolean;
  customer_visible: boolean;
  is_active: boolean;
  category_sort: number | string;
  sort_order: number | string;
  revision: number | string;
  updated_at: Date | string;
  source_sheet: string;
  source_row: number | string;
  payment_timing: PaymentTiming | null;
  category_payment_timing?: PaymentTiming | null;
  category_revision?: number | string | null;
  // Read as to_jsonb(...)->>'column' text, like payment_timing, so a database before 055 still reads false.
  coupon_excluded?: string | null;
  vendor_consignment?: string | null;
};

export const ITEM_FLAG_COLUMNS = (alias: string) =>
  `to_jsonb(${alias})->>'coupon_excluded' AS coupon_excluded, to_jsonb(${alias})->>'vendor_consignment' AS vendor_consignment`;

export type ResolvedPricingCatalogItem = PriceCatalogItem & {
  catalogVersionId: string;
  visitDiscountBasisPoints: number;
  categoryPaymentTiming: PaymentTiming;
  categoryRevision: number | null;
};

export function toItem(row: ItemRow): PriceCatalogItem {
  return {
    id: row.id,
    itemName: row.item_name,
    category: row.category,
    baseItemName: row.base_item_name,
    basePriceWon: Number(row.base_price_won),
    surchargeWon: Number(row.surcharge_won),
    listPriceWon: Number(row.list_price_won),
    sourceListPriceWon: Number(row.source_list_price_won),
    priceStatus: row.price_status,
    isStartingPrice: row.is_starting_price,
    customerVisible: row.customer_visible,
    isActive: row.is_active,
    categorySort: Number(row.category_sort),
    sortOrder: Number(row.sort_order),
    revision: Number(row.revision),
    updatedAt: new Date(row.updated_at).toISOString(),
    source: { sheet: row.source_sheet, row: Number(row.source_row) },
    paymentTiming: row.payment_timing ?? null,
    effectivePaymentTiming: resolvePaymentTiming(row.payment_timing, row.category_payment_timing),
    couponExcluded: row.coupon_excluded === "true",
    vendorConsignment: row.vendor_consignment === "true",
  };
}

export async function activeVersion(queryable: QueryExecutor, storeId: string): Promise<VersionRow> {
  const result = await queryable.query<VersionRow>(
    `SELECT
       id, version_key, source_file_name, source_sha256,
       visit_discount_basis_points, pickup_delivery_roundtrip_fee_won,
       surcharge_combination
     FROM price_catalog_versions
     WHERE store_id = $1 AND is_active
     LIMIT 1`,
    [storeId],
  );
  const version = result.rows[0];
  if (!version) {
    throw new IntakeServiceError("PRICE_CATALOG_NOT_FOUND", "활성 가격표를 찾을 수 없습니다.", 404);
  }
  return version;
}

export async function resolvePricingCatalogItems(
  queryable: QueryExecutor,
  storeId: string,
  itemIds: string[],
): Promise<Map<string, ResolvedPricingCatalogItem>> {
  const uniqueIds = [...new Set(itemIds)];
  if (uniqueIds.length === 0) return new Map();
  const version = await activeVersion(queryable, storeId);
  const result = await queryable.query<ItemRow>(
    `SELECT
       item.id, item.catalog_version_id, item.item_name, item.category, item.base_item_name,
       item.base_price_won, item.surcharge_won, item.list_price_won, item.source_list_price_won,
       item.price_status, item.is_starting_price, item.customer_visible, item.is_active,
       item.category_sort, item.sort_order, item.revision, item.updated_at, item.source_sheet, item.source_row,
       to_jsonb(item)->>'payment_timing' AS payment_timing,
       ${ITEM_FLAG_COLUMNS("item")},
       to_jsonb(category_setting)->>'payment_timing' AS category_payment_timing,
       category_setting.revision AS category_revision
     FROM price_catalog_items item
     LEFT JOIN price_catalog_categories category_setting
       ON category_setting.store_id = item.store_id
      AND category_setting.catalog_version_id = item.catalog_version_id
      AND category_setting.name = item.category
     WHERE item.store_id = $1 AND item.id = ANY($2::text[])`,
    [storeId, uniqueIds],
  );
  const rows = new Map(result.rows.map((row) => [row.id, row]));
  for (const itemId of uniqueIds) {
    const row = rows.get(itemId);
    if (!row) {
      throw new IntakeServiceError("CATALOG_ITEM_NOT_FOUND", "선택한 가격표 품목을 찾을 수 없습니다.", 400);
    }
    if (!row.is_active || row.catalog_version_id !== version.id) {
      throw new IntakeServiceError(
        "CATALOG_ITEM_INACTIVE",
        `${row.item_name} 품목은 현재 접수에 사용할 수 없습니다.`,
        409,
      );
    }
  }
  return new Map(result.rows.map((row) => [row.id, {
    ...toItem(row),
    catalogVersionId: row.catalog_version_id,
    visitDiscountBasisPoints: Number(version.visit_discount_basis_points),
    categoryPaymentTiming: resolvePaymentTiming(null, row.category_payment_timing),
    categoryRevision: row.category_revision == null ? null : Number(row.category_revision),
  }]));
}
