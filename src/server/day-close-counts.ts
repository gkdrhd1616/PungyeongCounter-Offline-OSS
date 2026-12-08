// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { QueryExecutor } from "@/server/database";

type Counts = { intake_count: number; release_count: number };

/** Accepted, noncancelled intakes created inside the outer day `day` (start_at/end_at; $1 is the store). */
const intakesIn = (day: string) => `FROM laundry_intakes intake
       WHERE intake.store_id = $1::uuid AND intake.confirmed_at IS NOT NULL
         AND intake.intake_state = 'CONFIRMED' AND intake.cancelled_at IS NULL
         AND intake.created_at >= ${day}.start_at AND intake.created_at < ${day}.end_at`;
/** The same accepted-intake rule for other day reads ('돈·연동' 점단가). */
export const acceptedIntakesIn = intakesIn;
/** One rule for '출고한 접수' inside the outer day `day`: an uncorrected customer or driver handoff ($1 is the store). */
const releasesIn = (day: string) => `FROM item_handoff_events event
       JOIN laundry_items item ON item.store_id = event.store_id
         AND item.id = event.laundry_item_id AND item.intake_id = event.intake_id
       JOIN laundry_intakes intake ON intake.store_id = item.store_id AND intake.id = item.intake_id
       WHERE event.store_id = $1::uuid
         AND event.action IN ('CUSTOMER_HANDOFF', 'ORDERHUB_DRIVER_HANDOFF')
         AND event.occurred_at >= ${day}.start_at AND event.occurred_at < ${day}.end_at
         AND NOT EXISTS (
           SELECT 1 FROM item_handoff_events correction
           WHERE correction.store_id = event.store_id
             AND correction.intake_id = event.intake_id
             AND correction.laundry_item_id = event.laundry_item_id
             AND correction.action = 'CORRECT_CUSTOMER_HANDOFF_TO_STORE'
             AND correction.before_handoff_revision = event.handoff_revision
             AND correction.handoff_revision = event.handoff_revision + 1
         )`;

/** Count noncancelled accepted intakes and distinct intakes with an uncorrected handoff on the store's calendar day. */
export async function readDayCloseCounts(db: QueryExecutor, storeId: string, day: string, timeZone: string) {
  const result = await db.query<Counts>(
    `WITH bounds AS (
       SELECT ($2::date::timestamp AT TIME ZONE $3::text) AS start_at,
              (($2::date + 1)::timestamp AT TIME ZONE $3::text) AS end_at
     )
     SELECT (
       SELECT COUNT(*)::integer ${intakesIn("bounds")}
     ) AS intake_count, (
       SELECT COUNT(DISTINCT event.intake_id)::integer
       ${releasesIn("bounds")}
     ) AS release_count FROM bounds`,
    [storeId, day, timeZone],
  );
  const { intake_count, release_count } = result.rows[0];
  return { intakeCount: intake_count, releaseCount: release_count };
}

type WeekRow = {
  business_date: string; time_zone: string; intake_count: number; release_count: number; lead_days: number | null; net_won: string;
};

/**
 * ('주간 지표 한 장') + : the seven store days ending on endDate,
 * oldest first, in ONE read-only statement apart from the day close. Per day: the same intake and release counts as the
 * day close, the median days from intake to its first release that day (one decimal; null without releases), and the
 * day close's 순수납 (Counter-native KRW ledger headers by their occurred time: PAYMENT − CANCELLATION − REFUND). No 미수
 * list. An unknown store answers no rows.
 */
export async function readDayCloseWeek(db: QueryExecutor, storeId: string, endDate: string) {
  const result = await db.query<WeekRow>(
    `WITH days AS (
       SELECT store.timezone AS time_zone, day.business_date,
              (day.business_date::timestamp AT TIME ZONE store.timezone) AS start_at,
              ((day.business_date + 1)::timestamp AT TIME ZONE store.timezone) AS end_at
       FROM stores store
       CROSS JOIN LATERAL (SELECT ($2::date - back) AS business_date FROM generate_series(0, 6) AS back) day
       WHERE store.id = $1::uuid
     )
     SELECT to_char(days.business_date, 'YYYY-MM-DD') AS business_date, days.time_zone, (
       SELECT COUNT(*)::integer ${intakesIn("days")}
     ) AS intake_count, releases.release_count, releases.lead_days, (
       SELECT (COALESCE(SUM(header.amount_won) FILTER (WHERE header.operation_kind = 'PAYMENT'), 0)
         - COALESCE(SUM(header.amount_won) FILTER (WHERE header.operation_kind IN ('CANCELLATION', 'REFUND')), 0))::text
       FROM native_payment_headers header
       WHERE header.store_id = $1::uuid AND header.provenance = 'COUNTER_NATIVE' AND header.currency = 'KRW'
         AND header.occurred_at >= days.start_at AND header.occurred_at < days.end_at
     ) AS net_won
     FROM days
     CROSS JOIN LATERAL (
       SELECT COUNT(*)::integer AS release_count, round((percentile_cont(0.5) WITHIN GROUP (
         ORDER BY GREATEST(EXTRACT(epoch FROM (first_release.occurred_at - first_release.intake_created_at)), 0) / 86400.0))::numeric, 1)::float8 AS lead_days
       FROM (
         SELECT event.intake_id, MIN(event.occurred_at) AS occurred_at, intake.created_at AS intake_created_at
         ${releasesIn("days")}
         GROUP BY event.intake_id, intake.created_at
       ) first_release
     ) releases
     ORDER BY days.business_date`,
    [storeId, endDate],
  );
  return result.rows.map(row => ({ businessDate: row.business_date, timeZone: row.time_zone, intakeCount: row.intake_count,
    releaseCount: row.release_count, releaseLeadDays: row.lead_days, netWon: row.net_won }));
}
