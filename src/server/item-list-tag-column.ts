// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { NUMBER_TAG_SLOT } from "@/domain/number-tag-input";
import { NUMBER_TAG_KIND } from "@/domain/physical-tag-kinds";

/**
 * 결정 37 (보고서 완성 8): a column for `laundry_items item` in the caller's FROM with the color code of the
 * item's current 번호택: the highest `seq` in the NUMBER_TAG PRIMARY slot (the same "current record" rule as the
 * 번호택 read), only while that record is an ATTACH. Same store and intake keys as the record's ownership keys.
 * SELECT only. NULL when the table is missing (older database) or the item has no attached 번호택.
 * A malformed attached tag has an unrecognized code so a stored assignment color cannot replace it.
 */
export function itemListTagColumnSql(physicalTags: boolean | undefined): string {
  if (!physicalTags) return "NULL::text AS physical_tag_color";
  return `(SELECT CASE WHEN current_tag.action = 'ATTACH' AND current_tag.kind = '${NUMBER_TAG_KIND}'
      THEN COALESCE(current_tag.fields->>'colorCode', '') END
    FROM physical_tag_records current_tag
    WHERE current_tag.store_id = item.store_id AND current_tag.intake_id = item.intake_id
      AND current_tag.laundry_item_id = item.id AND current_tag.slot = '${NUMBER_TAG_SLOT}'
    ORDER BY current_tag.seq DESC LIMIT 1) AS physical_tag_color`;
}
