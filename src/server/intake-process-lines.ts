// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomUUID } from "node:crypto";
import type { IntakeProcessLine } from "@/domain/intake-contracts";
import type { PaymentTiming } from "@/domain/payment-timing";
import type { QueryExecutor } from "@/server/database";
import type { ResolvedIntakeProcessLine } from "@/server/intake-pricing";

export async function insertIntakeProcessLines(
  transaction: QueryExecutor,
  storeId: string,
  intakeId: string,
  itemId: string,
  lines: readonly ResolvedIntakeProcessLine[],
): Promise<void> {
  for (const line of lines) {
    // The rate column (e2-0015) is named only for a line priced with a rate, which only the step's database prices.
    const rate = line.methodPriceRatePercent ?? null;
    await transaction.query(
      `INSERT INTO native_item_process_lines (
         id, store_id, intake_id, item_id, line_seq, role, client_line_id, label,
         catalog_item_id, catalog_item_name, catalog_version_id, catalog_revision,
         laundry_method_id, laundry_method_name, method_revision, method_pricing_mode,
         manual_price_won, base_price_won, surcharge_won, list_price_won,
         discount_basis_points, discount_won, final_price_won, price_status, is_starting_price, payment_timing_snapshot${rate === null ? "" : `,
         method_price_rate_percent`}
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
         $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26${rate === null ? "" : ", $27"}
       )`,
      [
        line.id ?? randomUUID(), storeId, intakeId, itemId, line.lineSeq, line.role,
        line.clientLineId, line.label, line.catalogItemId, line.catalogItemName,
        line.catalogVersionId, line.catalogRevision, line.laundryMethodId,
        line.laundryMethodName, line.methodRevision, line.methodPricingMode,
        line.manualPriceWon, line.basePriceWon, line.surchargeWon, line.listPriceWon,
        line.discountBasisPoints, line.discountWon, line.finalPriceWon, line.priceStatus,
        line.isStartingPrice, line.paymentTiming ?? null, ...(rate === null ? [] : [rate]),
      ],
    );
  }
}

type ProcessLineRow = {
  id: string;
  item_id: string;
  line_seq: number | string;
  role: "BASE" | "ADDITIONAL";
  label: string;
  catalog_item_id: string | null;
  catalog_item_name: string | null;
  catalog_version_id: string | null;
  laundry_method_id: string | null;
  laundry_method_name: string | null;
  list_price_won: number | string | null;
  discount_basis_points: number | string;
  discount_won: number | string | null;
  final_price_won: number | string | null;
  price_status: string | null;
  is_starting_price: boolean;
  payment_timing_snapshot: PaymentTiming | null;
};

export async function loadIntakeProcessLines(
  transaction: QueryExecutor,
  storeId: string,
  intakeId: string,
): Promise<Map<string, IntakeProcessLine[]>> {
  const result = await transaction.query<ProcessLineRow>(
    `SELECT effective.id, effective.item_id, effective.line_seq, effective.role, effective.label,
       effective.catalog_item_id, effective.catalog_item_name, effective.catalog_version_id,
       effective.laundry_method_id, effective.laundry_method_name, effective.list_price_won,
       effective.discount_basis_points, effective.discount_won, effective.final_price_won,
       effective.price_status, effective.is_starting_price,
       to_jsonb(original)->>'payment_timing_snapshot' AS payment_timing_snapshot
     FROM native_effective_item_process_lines effective
     JOIN native_item_process_lines original ON original.store_id = effective.store_id AND original.id = effective.id
       AND original.intake_id = effective.intake_id AND original.item_id = effective.item_id
     WHERE effective.store_id = $1 AND effective.intake_id = $2
     ORDER BY effective.item_id, effective.line_seq`,
    [storeId, intakeId],
  );
  const byItemId = new Map<string, IntakeProcessLine[]>();
  for (const row of result.rows) {
    const lines = byItemId.get(row.item_id) ?? [];
    lines.push({
      id: row.id,
      lineSeq: Number(row.line_seq),
      role: row.role,
      label: row.label,
      catalogItemId: row.catalog_item_id,
      catalogItemName: row.catalog_item_name,
      catalogVersionId: row.catalog_version_id,
      laundryMethodId: row.laundry_method_id,
      laundryMethodName: row.laundry_method_name,
      listPriceWon: row.list_price_won === null ? null : Number(row.list_price_won),
      discountBasisPoints: Number(row.discount_basis_points),
      discountWon: row.discount_won === null ? null : Number(row.discount_won),
      finalPriceWon: row.final_price_won === null ? null : Number(row.final_price_won),
      priceStatus: row.price_status,
      isStartingPrice: row.is_starting_price,
      paymentTiming: row.payment_timing_snapshot ?? null,
    });
    byItemId.set(row.item_id, lines);
  }
  return byItemId;
}
