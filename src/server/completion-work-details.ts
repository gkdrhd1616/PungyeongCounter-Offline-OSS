// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import type { CompletionItem } from "@/domain/completion-contracts";
import { intakeProcessLineSchema } from "@/domain/intake-contracts";
import { readItemAttributes } from "@/server/intake-item-attributes";
import { IntakeServiceError } from "@/server/errors";

export type CompletionWorkDetailsRow = {
  color_or_features: string | null;
  attribute_snapshot: unknown;
  process_lines: unknown;
  price_status_snapshot: string | null;
};

// Used inside the same SELECT as item_updated_at. No per-item queries, master
// joins, backfill, or separate price snapshot that can race the selected row.
export const COMPLETION_PROCESS_LINES_SQL = `COALESCE((
  SELECT jsonb_agg(jsonb_build_object(
    'id',line.id,'lineSeq',line.line_seq,'role',line.role,'label',line.label,
    'catalogItemId',line.catalog_item_id,'catalogItemName',line.catalog_item_name,
    'catalogVersionId',line.catalog_version_id,'laundryMethodId',line.laundry_method_id,
    'laundryMethodName',line.laundry_method_name,'listPriceWon',line.list_price_won,
    'discountBasisPoints',line.discount_basis_points,'discountWon',line.discount_won,
    'finalPriceWon',line.final_price_won,'priceStatus',line.price_status,
    'isStartingPrice',line.is_starting_price,
    'paymentTiming',to_jsonb(original)->>'payment_timing_snapshot'
  ) ORDER BY line.line_seq,line.id)
  FROM native_effective_item_process_lines line
  JOIN native_item_process_lines original ON original.store_id=line.store_id AND original.id=line.id
    AND original.intake_id=line.intake_id AND original.item_id=line.item_id
  WHERE line.store_id=item.store_id AND line.intake_id=item.intake_id AND line.item_id=item.id
), '[]'::jsonb)`;

const processLinesSchema = z.array(intakeProcessLineSchema).max(11).superRefine((lines, context) => {
  if (new Set(lines.map((line) => line.id)).size !== lines.length
    || lines.some((line, index) => line.lineSeq !== index + 1)) {
    context.addIssue({ code: "custom", message: "공정 이력의 순서 또는 식별자가 올바르지 않습니다." });
  }
});

export function readCompletionWorkDetails(row: CompletionWorkDetailsRow):
Pick<CompletionItem, "processLines" | "attributes" | "colorOrFeatures"> {
  const parsed = processLinesSchema.safeParse(row.process_lines);
  if (!parsed.success || (row.price_status_snapshot === "MULTI_PROCESS" && parsed.data.length === 0)) {
    // A missing/broken stored process must not silently look like base washing.
    throw new IntakeServiceError("COMPLETION_PROCESS_DETAILS_INVALID", "작업 공정 기록을 확인하지 못했습니다. 다시 조회해 주세요.", 500);
  }
  const attributes = readItemAttributes(row.attribute_snapshot);
  return {
    colorOrFeatures: row.color_or_features,
    ...(parsed.data.length ? { processLines: parsed.data } : {}),
    ...(attributes === undefined ? {} : { attributes }),
  };
}
