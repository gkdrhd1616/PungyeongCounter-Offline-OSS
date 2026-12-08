// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { IntakeProcessLine } from "@/domain/intake-contracts";
import type { ItemAttributeSnapshot } from "@/domain/item-option-contracts";
import type { PaymentHandoffSummary } from "@/domain/payment-contracts";
import type { ReceivableDisplay } from "@/domain/receivable-display";
import { isStoreNumberTagColor } from "@/domain/number-tag-input";
import { NUMBER_TAG_COLORS } from "@/domain/physical-tag-central-contracts";
import type { ListIntakePayment, ListItemPriceFacts, ListPhysicalTagColor } from "@/domain/shared-item-list";
import { readCompletionWorkDetails, type CompletionWorkDetailsRow } from "@/server/completion-work-details";
import type { LaundryDatabase, QueryExecutor, QueryResult } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { itemListTagColumnSql } from "@/server/item-list-tag-column";
import { readPaymentListFacts } from "@/server/payment-service";
import { safeErrorMetadata } from "@/server/safe-error-log";

/**
 * display-only list facts added to the 검수·완성 and 보관 reads (stage 1) and the 출고 read (stage 2).
 * SELECT only, inside the caller's store-scoped statement; nothing here writes, locks or
 * changes a saved price or payment. Request bodies never carry these fields.
 */

export type ItemListCapabilities = {
  processView: boolean;
  productGroups: boolean;
  /** 결정 37: `physical_tag_records` (migration 049) exists, so the list can read each item's 번호택 color. */
  physicalTags?: boolean;
};

export type ItemListWorkDetails = {
  processLines?: IntakeProcessLine[];
  attributes?: ItemAttributeSnapshot[];
  colorOrFeatures?: string | null;
  /** A broken stored process/attribute record: only that cell asks for a check; the list still opens. */
  workDetailsUnreadable?: true;
};

/**
 * a broken stored process/attribute record marks only that row's
 * cells for a check. The 보관·출고 lists keep opening; the completion read keeps its own fail rule.
 */
export function readItemListWorkDetails(row: CompletionWorkDetailsRow): ItemListWorkDetails {
  try {
    return readCompletionWorkDetails(row);
  } catch (error) {
    if (!(error instanceof IntakeServiceError)) throw error;
    return { colorOrFeatures: row.color_or_features, workDetailsUnreadable: true };
  }
}

export async function readItemListCapabilities(executor: QueryExecutor): Promise<ItemListCapabilities> {
  const row = (await executor.query<{ process_view: boolean; product_groups: boolean; physical_tags: boolean }>(
    `SELECT to_regclass('native_effective_item_process_lines') IS NOT NULL AS process_view,
       to_regclass('native_intake_product_group_components') IS NOT NULL
         AND to_regclass('native_intake_product_groups') IS NOT NULL
         AND to_regclass('native_item_process_lines') IS NOT NULL AS product_groups,
       to_regclass('physical_tag_records') IS NOT NULL AS physical_tags`,
  )).rows[0];
  return {
    processView: row?.process_view === true,
    productGroups: row?.product_groups === true,
    physicalTags: row?.physical_tags === true,
  };
}

export type ItemListPhysicalTagRow = { physical_tag_color: string | null };

export function itemListPhysicalTagColumnSql(capabilities: ItemListCapabilities): string {
  return itemListTagColumnSql(capabilities.physicalTags);
}

/** Only one of the store's ten colors is shown, with its own word; anything else shows no color, never a guess. */
export function readItemListPhysicalTagColor(row: ItemListPhysicalTagRow): ListPhysicalTagColor | undefined {
  const code = row.physical_tag_color;
  return isStoreNumberTagColor(code) ? { code, name: NUMBER_TAG_COLORS[code] } : undefined;
}

export type ItemListPriceRow = {
  has_price_snapshot: boolean;
  list_price_won_snapshot: number | string | null;
  final_price_won_snapshot: number | string | null;
  price_is_starting_snapshot: boolean | string | null;
  product_group_price: "INCLUDED" | "OTHER" | null;
};

/**
 * Columns for `laundry_items item` in the caller's FROM. A set component reads INCLUDED only while
 * its base charge sits in an intact set price line (no cancelled included component, no added
 * process with its own charge); every other set member reads OTHER and the list never shows a number.
 */
export function itemListPriceColumnsSql(capabilities: ItemListCapabilities): string {
  const productGroup = capabilities.productGroups ? `(
    SELECT CASE
      WHEN component.price_decision_kind = 'INCLUDED_IN_GROUP' AND product_group.has_group_charge
        AND NOT EXISTS (
          SELECT 1 FROM native_intake_product_group_components other
          JOIN laundry_items other_item ON other_item.store_id = other.store_id
            AND other_item.intake_id = other.intake_id AND other_item.id = other.item_id
          WHERE other.store_id = component.store_id AND other.intake_id = component.intake_id
            AND other.group_id = component.group_id AND other.price_decision_kind = 'INCLUDED_IN_GROUP'
            AND other_item.cancelled_at IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM native_item_process_lines extra
          WHERE extra.store_id = item.store_id AND extra.intake_id = item.intake_id
            AND extra.item_id = item.id AND extra.role <> 'BASE')
      THEN 'INCLUDED' ELSE 'OTHER' END
    FROM native_intake_product_group_components component
    JOIN native_intake_product_groups product_group ON product_group.store_id = component.store_id
      AND product_group.intake_id = component.intake_id AND product_group.id = component.group_id
    WHERE component.store_id = item.store_id AND component.intake_id = item.intake_id AND component.item_id = item.id
    LIMIT 1)` : "NULL::text";
  // Read through to_jsonb so an older schema without the price snapshot columns still opens; it then
  // has no price facts at all (shown as '—'), never a made-up 미정 or 0원.
  return `to_jsonb(item) ? 'final_price_won_snapshot' AS has_price_snapshot,
         to_jsonb(item)->>'list_price_won_snapshot' AS list_price_won_snapshot,
         to_jsonb(item)->>'final_price_won_snapshot' AS final_price_won_snapshot,
         to_jsonb(item)->>'price_is_starting_snapshot' AS price_is_starting_snapshot,
         ${productGroup} AS product_group_price`;
}

function won(value: number | string | null): number | null | undefined {
  if (value === null) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export function readItemListPriceFacts(row: ItemListPriceRow): ListItemPriceFacts | undefined {
  if (row.has_price_snapshot !== true) return undefined;
  const listPriceWon = won(row.list_price_won_snapshot), finalPriceWon = won(row.final_price_won_snapshot);
  const productGroup = row.product_group_price ?? "NONE";
  // An out-of-contract amount reads as '가격 확인 필요', never as a different number or as 미정.
  if (listPriceWon === undefined || finalPriceWon === undefined) {
    return { listPriceWon: null, finalPriceWon: null, isStartingPrice: null, productGroup, unreadable: true };
  }
  const starting = row.price_is_starting_snapshot;
  return {
    listPriceWon, finalPriceWon, productGroup,
    isStartingPrice: starting === null ? null : starting === true || starting === "true",
  };
}

/**
 * Receipt-level payment facts from the existing ledger read (the same rows the handoff path reads).
 * A ledger that is not ready or cannot be read leaves only this cell unavailable; the list still opens
 * and nothing is guessed or shown as 0원. The caller owns the read transaction.
 */
export async function readItemListIntakePayments(
  executor: QueryExecutor,
  storeId: string,
  intakeIds: readonly string[],
): Promise<ReadonlyMap<string, ListIntakePayment>> {
  const unavailable = (): ReadonlyMap<string, ListIntakePayment> => new Map(
    [...new Set(intakeIds)].map((intakeId) => [intakeId, { status: "UNAVAILABLE" } as const]),
  );
  if (intakeIds.length === 0) return new Map();
  await executor.query("SAVEPOINT item_list_payment_read");
  try {
    // 흐름 8차 PR B: the same read also gives each receipt's display-only '미수 N원 / 참고 …' (receivableDisplay).
    const facts = await readPaymentListFacts(executor, storeId, intakeIds);
    if (!facts) return unavailable();
    const result = new Map<string, ListIntakePayment>();
    for (const intakeId of new Set(intakeIds)) result.set(intakeId, toListIntakePayment(facts.summaries, intakeId, facts.receivables));
    return result;
  } catch (error) {
    await executor.query("ROLLBACK TO SAVEPOINT item_list_payment_read");
    console.error("item list payment cell unavailable", safeErrorMetadata(error));
    return unavailable();
  } finally {
    await executor.query("RELEASE SAVEPOINT item_list_payment_read");
  }
}

/**
 * The receipt-number cell from a ledger summary map the caller already read (출고 reads it for its own
 * payment facts in the same snapshot). A missing map or row is UNAVAILABLE, never 0원 or a guess.
 */
export function toListIntakePayment(
  summaries: ReadonlyMap<string, PaymentHandoffSummary> | null,
  intakeId: string,
  receivables?: ReadonlyMap<string, ReceivableDisplay> | null,
): ListIntakePayment {
  const summary = summaries?.get(intakeId);
  // 흐름 8차 PR B: display only; absent when the read did not give it (the cell then keeps its older lines).
  const receivable = receivables?.get(intakeId);
  return summary ? {
    status: "OK", state: summary.state, netRecordedWon: summary.netRecordedWon,
    referenceBalanceWon: summary.referenceBalanceWon,
    ...(receivable ? { receivable } : {}),
  } : { status: "UNAVAILABLE" };
}

/** Item price snapshots and ledger summaries must describe the same instant. */
export function readItemListSnapshot<Row extends { intake_id: string }>(
  database: LaundryDatabase,
  storeId: string,
  readItems: (executor: QueryExecutor) => Promise<QueryResult<Row>>,
): Promise<{ result: QueryResult<Row>; payments: ReadonlyMap<string, ListIntakePayment> }> {
  return database.transaction(async (transaction) => {
    await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await readItems(transaction);
    const payments = await readItemListIntakePayments(transaction, storeId, result.rows.map((row) => row.intake_id));
    return { result, payments };
  });
}
