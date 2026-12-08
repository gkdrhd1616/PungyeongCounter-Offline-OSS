// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { displayTagColor } from "@/domain/tag-number-pick";
import type { NumberTagColorCode } from "@/domain/number-tag-input";
import type { QueryExecutor } from "@/server/database";
import { itemListTagColumnSql } from "@/server/item-list-tag-column";

/** Resolve only the displayed item's current assignment in the requesting store. Reused numbers may belong to several items. */
export async function enrichItemTagColors(
  executor: QueryExecutor, storeId: string, items: readonly { itemId: string; tagLabel: string | null }[],
): Promise<Map<string, NumberTagColorCode | null>> {
  const expected = new Map(items.filter(item => item.tagLabel).map(item => [item.itemId, item.tagLabel]));
  const colors = new Map<string, NumberTagColorCode | null>();
  if (!expected.size) return colors;
  const capability = (await executor.query<{ color_column: boolean; physical_tags: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public.tag_assignments'::regclass
       AND a.attname = 'color_code' AND a.attnum > 0 AND NOT a.attisdropped) AS color_column,
       to_regclass('physical_tag_records') IS NOT NULL AS physical_tags`,
  )).rows[0];
  const colorColumn = capability?.color_column === true;
  const physicalTags = capability?.physical_tags === true;
  if (!colorColumn && !physicalTags) return colors;
  const matches = await executor.query<{ item_id: string; tag_label: string; stored_color: string | null; physical_tag_color: string | null }>(
    `SELECT item.id AS item_id, tag.tag_label, ${colorColumn ? "tag.color_code" : "NULL::text"} AS stored_color,
       ${itemListTagColumnSql(physicalTags)}
     FROM laundry_items item JOIN tag_assignments tag
       ON tag.store_id=item.store_id AND tag.laundry_item_id=item.id AND tag.released_at IS NULL
     WHERE item.store_id=$1::uuid AND item.id=ANY($2::uuid[])`, [storeId, [...expected.keys()]],
  );
  for (const row of matches.rows) {
    if (expected.get(row.item_id) !== row.tag_label) continue;
    const color = displayTagColor(physicalTags ? row.physical_tag_color : undefined,
      colorColumn ? row.stored_color : undefined);
    if (color !== undefined) colors.set(row.item_id, color && color.code);
  }
  return colors;
}
