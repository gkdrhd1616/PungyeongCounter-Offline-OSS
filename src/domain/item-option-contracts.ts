// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

export const ITEM_OPTION_KINDS = ["COLOR", "PATTERN", "BRAND", "CONDITION"] as const;
export const itemOptionKindSchema = z.enum(ITEM_OPTION_KINDS);
export type ItemOptionKind = z.infer<typeof itemOptionKindSchema>;
export const itemOptionIdSchema = z.uuid().transform((value) => value.toLowerCase());
export const itemOptionRevisionSchema = z.number().int().min(0).max(2_147_483_647);
const nameSchema = z.string().trim().min(1, "이름을 입력해 주세요.").max(80, "이름은 80자 이하여야 합니다.")
  .refine((value) => normalizeItemOptionName(value).length > 0, "공백만으로는 이름을 등록할 수 없습니다.")
  .refine((value) => !value.includes("\u0000"), "이름에 사용할 수 없는 문자가 있습니다.");
const colorHexSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "색상은 #RRGGBB 형식이어야 합니다.").transform((value) => value.toUpperCase());
const sortOrderSchema = z.number().int().min(0).max(1_000_000);

/** This key is for duplicate checking only. The operator's display name is preserved. */
export function normalizeItemOptionName(value: string): string {
  return value.normalize("NFKC").replace(/\p{White_Space}+/gu, " ").trim().toLocaleLowerCase("ko-KR");
}
function checkColor(value: { kind: ItemOptionKind; colorHex?: string | null }, context: z.RefinementCtx) {
  if (value.kind !== "COLOR" && value.colorHex != null) {
    context.addIssue({ code: "custom", path: ["colorHex"], message: "색상값은 색상 항목에만 입력할 수 있습니다." });
  }
}
export const itemOptionSchema = z.object({
  id: itemOptionIdSchema,
  kind: itemOptionKindSchema,
  name: nameSchema,
  colorHex: colorHexSchema.nullable(),
  sortOrder: sortOrderSchema,
  isActive: z.boolean(),
  revision: itemOptionRevisionSchema,
  updatedAt: z.iso.datetime(),
}).strict().superRefine(checkColor);
export type ItemOption = z.infer<typeof itemOptionSchema>;

export const listItemOptionsQuerySchema = z.object({
  kind: itemOptionKindSchema.optional(),
  includeInactive: z.enum(["true", "false"]).optional(),
}).strict();
export type ListItemOptionsQuery = z.infer<typeof listItemOptionsQuerySchema>;
export const createItemOptionSchema = z.object({
  kind: itemOptionKindSchema,
  name: nameSchema,
  colorHex: colorHexSchema.nullable().optional(),
  sortOrder: sortOrderSchema.optional(),
}).strict().superRefine(checkColor);
export type CreateItemOption = z.infer<typeof createItemOptionSchema>;
export const updateItemOptionSchema = z.object({
  expectedRevision: itemOptionRevisionSchema,
  name: nameSchema.optional(),
  colorHex: colorHexSchema.nullable().optional(),
  sortOrder: sortOrderSchema.optional(),
  isActive: z.boolean().optional(),
}).strict().refine((value) => value.name !== undefined || value.colorHex !== undefined
  || value.sortOrder !== undefined || value.isActive !== undefined, { message: "변경할 항목을 한 개 이상 입력해 주세요." });
export type UpdateItemOption = z.infer<typeof updateItemOptionSchema>;

export const itemAttributeSelectionSchema = z.object({
  optionId: itemOptionIdSchema,
  expectedRevision: itemOptionRevisionSchema,
}).strict();
export type ItemAttributeSelection = z.infer<typeof itemAttributeSelectionSchema>;
export const itemAttributeSelectionsSchema = z.array(itemAttributeSelectionSchema).max(20, "한 품목에는 최대 20개 특징을 선택할 수 있습니다.")
  .superRefine((selections, context) => {
    const seen = new Set<string>();
    selections.forEach((selection, index) => {
      if (seen.has(selection.optionId)) context.addIssue({ code: "custom", path: [index, "optionId"], message: "같은 특징을 두 번 선택할 수 없습니다." });
      seen.add(selection.optionId);
    });
  });
export const itemAttributeSnapshotSchema = z.object({
  optionId: itemOptionIdSchema,
  kind: itemOptionKindSchema,
  name: nameSchema,
  colorHex: colorHexSchema.nullable(),
  optionRevision: itemOptionRevisionSchema,
}).strict().superRefine(checkColor);
export type ItemAttributeSnapshot = z.infer<typeof itemAttributeSnapshotSchema>;

export const itemOptionWriteResultSchema = z.object({ option: itemOptionSchema }).strict();
export const itemOptionEventSchema = z.object({
  id: z.uuid(), optionId: itemOptionIdSchema,
  kind: z.enum(["CREATED", "UPDATED", "HIDDEN", "REACTIVATED"]),
  before: itemOptionSchema.nullable(), after: itemOptionSchema,
  actorRole: z.literal("LOCAL_API"), recordedAt: z.iso.datetime(),
}).strict();
export type ItemOptionEvent = z.infer<typeof itemOptionEventSchema>;
export const itemOptionHistoryQuerySchema = z.object({
  beforeRevision: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
}).strict();
export type ItemOptionHistoryQuery = z.infer<typeof itemOptionHistoryQuerySchema>;
