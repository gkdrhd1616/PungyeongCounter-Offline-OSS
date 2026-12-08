// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CreateIntakeInput } from "@/domain/intake-contracts";
import { PICKUP_DATE_PAST_MESSAGE } from "@/domain/pickup-expected-date";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";

export const EXPECTED_DELIVERY_DATE_PAST = "EXPECTED_DELIVERY_DATE_PAST";

/**
 * UI2-11b (D-18 A): a new-intake confirmation (/api/intakes/submit and /api/intakes/submit-products)
 * must not save a store-pickup expected date that is already past in the store's own timezone
 * (stores.timezone of the server-runtime storeId). The date is never adjusted or replaced.
 *
 * Callers run this under the store lock, after every idempotent replay path and inside their write
 * savepoint, so the existing NOT_APPLIED rejection receipts record the refusal. Scope is deliberately
 * narrow: ORDERHUB_DELIVERY intakes, a request without the field, DRAFT POST /api/intakes and intake
 * correction PATCH are not checked here.
 */
export async function assertNewIntakeExpectedDateNotPast(
  tx: QueryExecutor, storeId: string,
  input: Pick<CreateIntakeInput, "expectedDeliveryDate" | "outboundHandoffMethod">, now: Date,
): Promise<void> {
  const date = input.expectedDeliveryDate;
  if (date === undefined || input.outboundHandoffMethod === "ORDERHUB_DELIVERY") return;
  const today = (await tx.query<{ today: string }>(
    "SELECT to_char(($2::timestamptz AT TIME ZONE store.timezone)::date,'YYYY-MM-DD') AS today FROM stores store WHERE store.id=$1::uuid",
    [storeId, now.toISOString()])).rows[0]?.today;
  if (today === undefined) throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
  // Both values are zero-padded ISO calendar dates, so string order is date order.
  if (date < today) throw new IntakeServiceError(EXPECTED_DELIVERY_DATE_PAST, PICKUP_DATE_PAST_MESSAGE, 409);
}
