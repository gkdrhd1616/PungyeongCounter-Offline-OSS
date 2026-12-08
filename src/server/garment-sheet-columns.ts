// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { garmentSheetItemColumnsSchema, type GarmentSheetItemColumns } from "@/domain/garment-sheet/columns";
import type { QueryExecutor } from "@/server/database";

/**
 * 세탁물 시트 2단계: whether laundry_items has the garment sheet columns of schema step
 * e2-0016 (intake_channel, inspection_mark, inspection_note, photo_ref, expected_ship_date, actual_handoff_method,
 * orderhub_garment_ref; the step adds all seven at once, so one is read). A database without the step (older test schemas,
 * the epoch 1 migrations) writes the garment exactly as before and the sheet's field write refuses with
 * GARMENT_SHEET_NOT_READY. The device intake core keeps its own copy of this check: it is an SDK input and imports no new
 * module.
 */
export async function laundryItemSheetColumnsReady(queryable: QueryExecutor): Promise<boolean> {
  const row = (await queryable.query<{ present: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public.laundry_items'::regclass
       AND a.attname = 'intake_channel' AND a.attnum > 0 AND NOT a.attisdropped) AS present`,
  )).rows[0];
  return row?.present === true;
}

/** The SQL column name prefix of the sheet fragment's output columns (sheet_intake_channel, ...). */
export const GARMENT_SHEET_COLUMN_PREFIX = "sheet_";

const SHEET_SQL_COLUMNS = Object.freeze([
  ["intakeChannel", "intake_channel"],
  ["inspectionMark", "inspection_mark"],
  ["inspectionNote", "inspection_note"],
  ["photoRef", "photo_ref"],
  ["expectedShipDate", "expected_ship_date"],
  ["actualHandoffMethod", "actual_handoff_method"],
] as const satisfies readonly (readonly [keyof GarmentSheetItemColumns, string])[]);

/**
 * 세탁물 시트 3단계 화면: the select-list fragment that adds a garment's sheet columns to an
 * existing laundry_items read, "to_jsonb(<alias>)->>'intake_channel' AS sheet_intake_channel, ..." (six columns, no
 * trailing comma). Read through to_jsonb so a database without e2-0016 reads every one as NULL instead of failing. It is
 * a select-list addition only: it adds no join, condition, order or limit to the read it is put in.
 */
export function garmentSheetItemColumnsSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/u.test(alias)) throw new Error(`garment sheet column alias must be a plain SQL name: ${alias}`);
  return SHEET_SQL_COLUMNS
    .map(([, column]) => `to_jsonb(${alias})->>'${column}' AS ${GARMENT_SHEET_COLUMN_PREFIX}${column}`)
    .join(",");
}

/** Reads the fragment's six output columns of one row into the screen's columns object (a missing column reads null). */
export function parseGarmentSheetItemColumns(row: Readonly<Record<string, unknown>>): GarmentSheetItemColumns {
  const value: Record<string, unknown> = {};
  for (const [key, column] of SHEET_SQL_COLUMNS) value[key] = row[`${GARMENT_SHEET_COLUMN_PREFIX}${column}`] ?? null;
  return garmentSheetItemColumnsSchema.parse(value);
}
