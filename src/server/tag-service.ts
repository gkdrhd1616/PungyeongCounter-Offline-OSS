// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { LaundryDatabase, QueryExecutor } from "@/server/database";

type TagRow = { tag_label: string };

/**
 * D③-1: tag numbers are reused, so the store's latest tag is its MOST RECENT assignment, not its
 * highest label. The tags one intake or addition writes share one assigned_at (the transaction time), so the item order
 * breaks that tie (the last allocated tag), then the tag id.
 */
export async function findLatestTagLabel(
  queryable: QueryExecutor,
  storeId: string,
): Promise<string | null> {
  const result = await queryable.query<TagRow>(
    `SELECT btrim(tag.tag_label) AS tag_label
     FROM tag_assignments tag
     LEFT JOIN laundry_items item ON item.id = tag.laundry_item_id AND item.store_id = tag.store_id
     WHERE tag.store_id = $1
       AND tag.provider IN ('PAPER_TAG', 'EZHARA')
       AND btrim(tag.tag_label) ~ '^[0-9]{2}-[0-9]{3}$'
     ORDER BY tag.assigned_at DESC, item.item_seq DESC NULLS LAST, tag.id DESC
     LIMIT 1`,
    [storeId],
  );
  const latest = result.rows[0]?.tag_label ?? null;
  // Opt-in offline authority is absent on older/preparation databases. Once it
  // is installed, online auto-allocation must advance past its reserved labels.
  const optional = await queryable.query<{ present: string | null }>(
    "SELECT to_regclass('public.counter_offline_intake_reserved_tags')::text AS present",
  );
  if (!optional.rows[0]?.present) return latest;
  const reserved = await queryable.query<TagRow>(
    "SELECT tag_label FROM counter_offline_intake_reserved_tags WHERE store_id=$1 ORDER BY tag_label DESC LIMIT 1",
    [storeId],
  );
  const reservedLatest = reserved.rows[0]?.tag_label ?? null;
  return reservedLatest && (!latest || reservedLatest > latest) ? reservedLatest : latest;
}

export class TagService {
  constructor(private readonly database: LaundryDatabase) {}

  latest(storeId: string): Promise<string | null> {
    return findLatestTagLabel(this.database, storeId);
  }
}
