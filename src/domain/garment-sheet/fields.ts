// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

/**
 * 세탁물 시트 2단계, design section C: the staff write of one garment's sheet fields,
 * POST /api/garment-sheet/items/[id]/fields. Only the Counter-owned sheet columns that have no other writer are written
 * here: 검수 (inspection_mark ○ △ ✕), 검수 메모, 사진 참조 and the garment's own 출고예정일. Each key that is present is set
 * (null clears it); an absent key is left as it is. The planned handoff method keeps its own write (POST
 * /api/handoff-items/methods, its intake version and locker checks) and 특징 keeps the intake edit (PATCH /api/intakes/[id],
 * its OrderHub edit event), so neither is accepted here. Nothing here changes an amount: ✕ (REFUSED) is a record, a price
 * still changes only through a price operation.
 */
export const GARMENT_SHEET_FIELDS_SCOPE = "garment-sheet.fields.v1" as const;
export const GARMENT_INSPECTION_MARKS = ["NORMAL", "ISSUE", "REFUSED"] as const;
export type GarmentInspectionMark = (typeof GARMENT_INSPECTION_MARKS)[number];

/** Trimmed text, 1..max characters, or null to clear (the DB checks the same: btrim(value)=value, length 1..max). */
const sheetText = (max: number) => z.union([
  z.string().trim().min(1, "빈 값은 null로 지워 주세요.").max(max, `${max}자 이하로 입력해 주세요.`),
  z.null(),
]);

export const garmentSheetFieldsSchema = z.object({
  inspectionMark: z.union([z.enum(GARMENT_INSPECTION_MARKS), z.null()]).optional(),
  inspectionNote: sheetText(500).optional(),
  photoRef: sheetText(500).optional(),
  expectedShipDate: z.union([z.iso.date("YYYY-MM-DD 날짜로 입력해 주세요."), z.null()]).optional(),
}).strict().refine((fields) => Object.values(fields).some((value) => value !== undefined), "바꿀 항목을 하나 이상 보내 주세요.");
export type GarmentSheetFields = z.infer<typeof garmentSheetFieldsSchema>;

export const garmentSheetFieldsInputSchema = z.object({
  /** The garment row's updated_at as the sheet read it (its optimistic version). */
  expectedItemUpdatedAt: z.iso.datetime({ offset: true }),
  fields: garmentSheetFieldsSchema,
}).strict();
export type GarmentSheetFieldsInput = z.infer<typeof garmentSheetFieldsInputSchema>;

export type GarmentSheetFieldValues = {
  inspectionMark: GarmentInspectionMark | null;
  inspectionNote: string | null;
  photoRef: string | null;
  expectedShipDate: string | null;
};

export type GarmentSheetFieldsResult = {
  itemId: string;
  intakeId: string;
  changed: boolean;
  before: GarmentSheetFieldValues;
  after: GarmentSheetFieldValues;
  itemUpdatedAt: string;
};
