// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  TODAY_RECEIVED_METHODS,
  todayReceivedResponseSchema,
  type TodayReceivedBucket,
  type TodayReceivedMethod,
  type TodayReceivedResponse,
} from "@/domain/today-received-contracts";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";

type Kind = "PAYMENT" | "CANCELLATION" | "REFUND";
type Row = {
  time_zone: string;
  business_date: string;
  headers: { kind: Kind; count: number; amountWon: string }[];
  tenders: { kind: Kind; method: TodayReceivedMethod; amountWon: string }[];
};

/**
 * 결정 3 '오늘 받은 돈'. One SQL statement, hence one statement snapshot: it fixes the store's calendar day at
 * `now` in stores.timezone, takes the Counter native ledger headers whose occurred_at falls in that day
 * (local midnight to the next local midnight, a calendar day added before conversion as the 결제·미수 period does),
 * and adds up their header amounts and their tender lines by kind and method. Day close can select another calendar day.
 * store_id comes from the server runtime
 * and binds every table. Read only: nothing is written, recalculated or derived from intake prices.
 */
export async function readTodayReceived(
  db: QueryExecutor, storeId: string, now: Date, day: string | null = null,
): Promise<TodayReceivedResponse> {
  const result = await db.query<Row>(
    `WITH bounds AS (
       SELECT store.timezone AS zone, COALESCE($3::date, ($2::timestamptz AT TIME ZONE store.timezone)::date) AS day
       FROM stores store WHERE store.id = $1::uuid
     ), day_headers AS (
       SELECT header.id, header.operation_kind, header.amount_won
       FROM native_payment_headers header CROSS JOIN bounds
       WHERE header.store_id = $1::uuid
         AND header.provenance = 'COUNTER_NATIVE' AND header.currency = 'KRW'
         AND header.occurred_at >= (bounds.day::timestamp AT TIME ZONE bounds.zone)
         AND header.occurred_at < ((bounds.day + 1)::timestamp AT TIME ZONE bounds.zone)
     )
     SELECT bounds.zone AS time_zone, to_char(bounds.day, 'YYYY-MM-DD') AS business_date,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('kind', kinds.operation_kind, 'count', kinds.header_count,
           'amountWon', kinds.amount_won) ORDER BY kinds.operation_kind)
         FROM (
           SELECT operation_kind, COUNT(*)::integer AS header_count, SUM(amount_won)::text AS amount_won
           FROM day_headers GROUP BY operation_kind
         ) kinds
       ), '[]'::jsonb) AS headers,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('kind', sums.operation_kind, 'method', sums.method,
           'amountWon', sums.amount_won) ORDER BY sums.operation_kind, sums.method)
         FROM (
           SELECT header.operation_kind, tender.method, SUM(tender.amount_won)::text AS amount_won
           FROM day_headers header
           JOIN native_payment_tenders tender ON tender.store_id = $1::uuid AND tender.payment_id = header.id
           GROUP BY header.operation_kind, tender.method
         ) sums
       ), '[]'::jsonb) AS tenders
     FROM bounds`,
    [storeId, now.toISOString(), day],
  );
  const row = result.rows[0];
  if (!row) throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);

  const invalid = () => new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
  const bucket = (kind: Kind): TodayReceivedBucket => {
    const header = row.headers.find(entry => entry.kind === kind);
    const byMethod = Object.fromEntries(TODAY_RECEIVED_METHODS.map(method => [method,
      row.tenders.find(entry => entry.kind === kind && entry.method === method)?.amountWon ?? "0"])) as TodayReceivedBucket["byMethod"];
    const total = BigInt(header?.amountWon ?? "0");
    // A header's tenders always add up to the header (ledger write rule). If stored rows ever disagree, show nothing
    // rather than two different totals; a tender method outside the three is refused by the schema below.
    const split = TODAY_RECEIVED_METHODS.reduce((sum, method) => sum + BigInt(byMethod[method]), BigInt(0));
    if (split !== total || row.tenders.some(entry => entry.kind === kind && !TODAY_RECEIVED_METHODS.includes(entry.method))) throw invalid();
    return { totalWon: total.toString(), count: header?.count ?? 0, byMethod };
  };
  const received = bucket("PAYMENT");
  const cancelled = bucket("CANCELLATION");
  const refunded = bucket("REFUND");
  const net = BigInt(received.totalWon) - BigInt(cancelled.totalWon) - BigInt(refunded.totalWon);
  const response = todayReceivedResponseSchema.safeParse({
    scope: "COUNTER_NATIVE", readOnly: true, businessDate: row.business_date, timeZone: row.time_zone,
    readAt: now.toISOString(), received, cancelled, refunded, netWon: net.toString(), newReceivables: null,
  });
  if (!response.success) throw invalid();
  return response.data;
}
