// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { TodayUnitPriceRange } from "@/domain/today-unit-price-contracts";
import type { QueryExecutor } from "@/server/database";
import { acceptedIntakesIn } from "@/server/day-close-counts";

type Row = { business_date: string; time_zone: string; received_won: string; item_count: number; paying_customers: number };

/**
 * '돈·연동' 점단가·객단가: the `range` store days ending today, oldest first, in ONE
 * read-only statement. Today is the store's calendar day at `now` in stores.timezone; each day runs from local midnight
 * to the next local midnight. Per day: the PAYMENT ledger headers' sum and their distinct customers (Counter-native KRW,
 * by occurred_at), and the noncancelled items of the intakes accepted that day under the day close's intake rule.
 * store_id comes from the server runtime and binds every table. Nothing is written. An unknown store answers no rows.
 */
export async function readTodayUnitPrices(db: QueryExecutor, storeId: string, now: Date, range: TodayUnitPriceRange) {
  const result = await db.query<Row>(
    `WITH days AS (
       SELECT store.timezone AS time_zone, day.business_date,
              (day.business_date::timestamp AT TIME ZONE store.timezone) AS start_at,
              ((day.business_date + 1)::timestamp AT TIME ZONE store.timezone) AS end_at
       FROM stores store
       CROSS JOIN LATERAL (
         SELECT (($2::timestamptz AT TIME ZONE store.timezone)::date - back) AS business_date
         FROM generate_series(0, $3::integer - 1) AS back
       ) day
       WHERE store.id = $1::uuid
     ), payments AS (
       SELECT days.business_date, SUM(header.amount_won) AS received_won,
         COUNT(DISTINCT header.customer_id)::integer AS paying_customers
       FROM days JOIN native_payment_headers header
         ON header.store_id = $1::uuid AND header.provenance = 'COUNTER_NATIVE' AND header.currency = 'KRW'
        AND header.operation_kind = 'PAYMENT'
        AND header.occurred_at >= days.start_at AND header.occurred_at < days.end_at
       GROUP BY days.business_date
     )
     SELECT to_char(days.business_date, 'YYYY-MM-DD') AS business_date, days.time_zone,
       COALESCE(payments.received_won, 0)::text AS received_won,
       COALESCE(payments.paying_customers, 0) AS paying_customers,
       (SELECT COUNT(*)::integer FROM laundry_items item
         WHERE item.store_id = $1::uuid AND item.cancelled_at IS NULL
           AND item.intake_id IN (SELECT intake.id ${acceptedIntakesIn("days")})) AS item_count
     FROM days LEFT JOIN payments USING (business_date) ORDER BY days.business_date`,
    [storeId, now.toISOString(), range],
  );
  return result.rows.map((row) => ({ businessDate: row.business_date, timeZone: row.time_zone, receivedWon: row.received_won,
    itemCount: row.item_count, payingCustomerCount: row.paying_customers }));
}
