// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { SALES_ANALYSIS_TOP_ITEMS, type SalesAnalysisDay, type SalesAnalysisItem } from "@/domain/store-sales-analysis";
import type { QueryExecutor } from "@/server/database";
import { acceptedIntakesIn } from "@/server/day-close-counts";

type DayRow = {
  business_date: string; sales_won: string; sales_intakes: number; sales_items: number; undecided_intakes: number;
  undecided_items: number; intake_count: number; item_count: number; received_won: string; cash_won: string;
  card_won: string; transfer_won: string; refund_won: string; cancellation_won: string;
};
type ItemRow = { item_name: string; item_count: number; priced_won: string; undecided_count: number };

/** The store's calendar date at `now` and its time zone; null for an unknown store. */
export async function readStoreToday(db: QueryExecutor, storeId: string, now: Date): Promise<{ today: string; timeZone: string } | null> {
  const result = await db.query<{ today: string; time_zone: string }>(
    `SELECT to_char(($2::timestamptz AT TIME ZONE store.timezone)::date, 'YYYY-MM-DD') AS today, store.timezone AS time_zone
     FROM stores store WHERE store.id = $1::uuid`,
    [storeId, now.toISOString()],
  );
  const row = result.rows[0];
  return row ? { today: row.today, timeZone: row.time_zone } : null;
}

// The day series and its local-midnight bounds ($1 store, $2 first date, $3 last date).
const DAYS_CTE = `days AS (
       SELECT day::date AS business_date,
              (day::date::timestamp AT TIME ZONE store.timezone) AS start_at,
              ((day::date + 1)::timestamp AT TIME ZONE store.timezone) AS end_at
       FROM stores store CROSS JOIN generate_series($2::date, $3::date, interval '1 day') AS day
       WHERE store.id = $1::uuid
     )`;

/**
 * 매출 분석 (definition: src/domain/store-sales-analysis.ts), one row per store day from `from` to `to` in
 * ONE read-only statement. The accepted-intake rule is the day close's (acceptedIntakesIn); "decided" is
 * pricing_complete without a starting price. Ledger sums are COUNTER_NATIVE KRW headers by occurred_at. store_id
 * comes from the server runtime and binds every table. Nothing is written. An unknown store answers no rows.
 */
export async function readStoreSalesDays(db: QueryExecutor, storeId: string, from: string, to: string): Promise<SalesAnalysisDay[]> {
  const result = await db.query<DayRow>(
    `WITH ${DAYS_CTE}, intakes AS (
       SELECT days.business_date, intake.total_won,
              (intake.pricing_complete AND intake.pricing_has_starting_price IS NOT TRUE) AS decided,
              (SELECT COUNT(*)::integer FROM laundry_items item
                WHERE item.store_id = $1::uuid AND item.intake_id = intake.id AND item.cancelled_at IS NULL) AS items
       FROM days CROSS JOIN LATERAL (
         SELECT intake.id, intake.total_won, intake.pricing_complete, intake.pricing_has_starting_price ${acceptedIntakesIn("days")}
       ) intake
     ), intake_days AS (
       SELECT business_date,
              COALESCE(SUM(total_won) FILTER (WHERE decided), 0) AS sales_won,
              COUNT(*) FILTER (WHERE decided)::integer AS sales_intakes,
              COALESCE(SUM(items) FILTER (WHERE decided), 0)::integer AS sales_items,
              COUNT(*) FILTER (WHERE NOT decided)::integer AS undecided_intakes,
              COALESCE(SUM(items) FILTER (WHERE NOT decided), 0)::integer AS undecided_items,
              COUNT(*)::integer AS intake_count,
              COALESCE(SUM(items), 0)::integer AS item_count
       FROM intakes GROUP BY business_date
     ), headers AS (
       SELECT days.business_date,
              COALESCE(SUM(header.amount_won) FILTER (WHERE header.operation_kind = 'PAYMENT'), 0) AS received_won,
              COALESCE(SUM(header.amount_won) FILTER (WHERE header.operation_kind = 'REFUND'), 0) AS refund_won,
              COALESCE(SUM(header.amount_won) FILTER (WHERE header.operation_kind = 'CANCELLATION'), 0) AS cancellation_won
       FROM days JOIN native_payment_headers header
         ON header.store_id = $1::uuid AND header.provenance = 'COUNTER_NATIVE' AND header.currency = 'KRW'
        AND header.occurred_at >= days.start_at AND header.occurred_at < days.end_at
       GROUP BY days.business_date
     ), tenders AS (
       SELECT days.business_date,
              COALESCE(SUM(tender.amount_won) FILTER (WHERE tender.method = 'CASH'), 0) AS cash_won,
              COALESCE(SUM(tender.amount_won) FILTER (WHERE tender.method = 'CARD'), 0) AS card_won,
              COALESCE(SUM(tender.amount_won) FILTER (WHERE tender.method = 'BANK_TRANSFER'), 0) AS transfer_won
       FROM days JOIN native_payment_headers header
         ON header.store_id = $1::uuid AND header.provenance = 'COUNTER_NATIVE' AND header.currency = 'KRW'
        AND header.operation_kind = 'PAYMENT'
        AND header.occurred_at >= days.start_at AND header.occurred_at < days.end_at
       JOIN native_payment_tenders tender ON tender.store_id = $1::uuid AND tender.payment_id = header.id
       GROUP BY days.business_date
     )
     SELECT to_char(days.business_date, 'YYYY-MM-DD') AS business_date,
            COALESCE(intake_days.sales_won, 0)::text AS sales_won,
            COALESCE(intake_days.sales_intakes, 0) AS sales_intakes,
            COALESCE(intake_days.sales_items, 0) AS sales_items,
            COALESCE(intake_days.undecided_intakes, 0) AS undecided_intakes,
            COALESCE(intake_days.undecided_items, 0) AS undecided_items,
            COALESCE(intake_days.intake_count, 0) AS intake_count,
            COALESCE(intake_days.item_count, 0) AS item_count,
            COALESCE(headers.received_won, 0)::text AS received_won,
            COALESCE(tenders.cash_won, 0)::text AS cash_won,
            COALESCE(tenders.card_won, 0)::text AS card_won,
            COALESCE(tenders.transfer_won, 0)::text AS transfer_won,
            COALESCE(headers.refund_won, 0)::text AS refund_won,
            COALESCE(headers.cancellation_won, 0)::text AS cancellation_won
     FROM days
     LEFT JOIN intake_days USING (business_date)
     LEFT JOIN headers USING (business_date)
     LEFT JOIN tenders USING (business_date)
     ORDER BY days.business_date`,
    [storeId, from, to],
  );
  return result.rows.map((row) => ({
    businessDate: row.business_date, salesWon: row.sales_won, salesIntakeCount: row.sales_intakes,
    salesItemCount: row.sales_items, undecidedIntakeCount: row.undecided_intakes, undecidedItemCount: row.undecided_items,
    intakeCount: row.intake_count, itemCount: row.item_count, receivedWon: row.received_won, cashWon: row.cash_won,
    cardWon: row.card_won, transferWon: row.transfer_won, refundWon: row.refund_won, cancellationWon: row.cancellation_won,
  }));
}

/**
 * The most counted item names over from..to (the same accepted intakes): every noncancelled item, and the sum of the
 * decided item prices (final_price_won_snapshot, no starting price). Item prices are before intake-level discounts,
 * so they need not add up to 매출. Ties keep a stable order by name.
 */
export async function readStoreSalesTopItems(db: QueryExecutor, storeId: string, from: string, to: string): Promise<SalesAnalysisItem[]> {
  const result = await db.query<ItemRow>(
    `WITH ${DAYS_CTE}
     SELECT item.item_name, COUNT(*)::integer AS item_count,
            COALESCE(SUM(item.final_price_won_snapshot) FILTER (
              WHERE item.final_price_won_snapshot IS NOT NULL AND item.price_is_starting_snapshot IS NOT TRUE), 0)::text AS priced_won,
            COUNT(*) FILTER (WHERE item.final_price_won_snapshot IS NULL OR item.price_is_starting_snapshot IS TRUE)::integer AS undecided_count
     FROM days CROSS JOIN LATERAL (SELECT intake.id ${acceptedIntakesIn("days")}) intake
     JOIN laundry_items item ON item.store_id = $1::uuid AND item.intake_id = intake.id AND item.cancelled_at IS NULL
     GROUP BY item.item_name
     ORDER BY COUNT(*) DESC, item.item_name
     LIMIT ${SALES_ANALYSIS_TOP_ITEMS}`,
    [storeId, from, to],
  );
  return result.rows.map((row) => ({ itemName: row.item_name, itemCount: row.item_count, pricedWon: row.priced_won,
    undecidedCount: row.undecided_count }));
}
