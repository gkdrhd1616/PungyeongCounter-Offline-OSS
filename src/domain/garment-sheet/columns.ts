// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { GARMENT_INSPECTION_MARKS } from "@/domain/garment-sheet/fields";

/**
 * 세탁물 시트 3단계 화면: the garment sheet's cheap per-garment columns that the existing 조회
 * 완성 / 출고 reads add to their SELECT list (src/server/garment-sheet-columns.ts holds the SQL fragment and the parser).
 * Every value is nullable: a database without schema step e2-0016 reads all six as null, and a stored null keeps its own
 * meaning (검수 기록 없음, 접수 날짜 따름, ...). A screen that did not receive this object at all shows "—", never a default.
 * Read only: nothing here writes; the writes stay POST /api/garment-sheet/items/[id]/fields and their own paths.
 */
export const GARMENT_INTAKE_CHANNELS = ["ORDERHUB", "WALK_IN", "PHONE", "REWORK"] as const;
export type GarmentIntakeChannel = (typeof GARMENT_INTAKE_CHANNELS)[number];
export const GARMENT_HANDOFF_METHODS = ["STORE_PICKUP", "ORDERHUB_DELIVERY", "LOCKER"] as const;
export type GarmentHandoffMethod = (typeof GARMENT_HANDOFF_METHODS)[number];

export const garmentSheetItemColumnsSchema = z.object({
  intakeChannel: z.enum(GARMENT_INTAKE_CHANNELS).nullable(),
  inspectionMark: z.enum(GARMENT_INSPECTION_MARKS).nullable(),
  inspectionNote: z.string().nullable(),
  photoRef: z.string().nullable(),
  expectedShipDate: z.iso.date().nullable(),
  actualHandoffMethod: z.enum(GARMENT_HANDOFF_METHODS).nullable(),
}).strict();
export type GarmentSheetItemColumns = z.infer<typeof garmentSheetItemColumnsSchema>;

/** The six keys in the fixed order of the SQL fragment. */
export const GARMENT_SHEET_ITEM_COLUMN_KEYS = Object.freeze([
  "intakeChannel", "inspectionMark", "inspectionNote", "photoRef", "expectedShipDate", "actualHandoffMethod",
] as const satisfies readonly (keyof GarmentSheetItemColumns)[]);
