// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  itemAttributeSelectionsSchema, itemAttributeSnapshotSchema, itemOptionSchema,
  type ItemAttributeSelection, type ItemAttributeSnapshot, type ItemOption,
} from "@/domain/item-option-contracts";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";

export type OptionRow = {
  id: string; kind: ItemOption["kind"]; name: string; color_hex: string | null;
  sort_order: number; is_active: boolean; revision: number; updated_at: Date | string;
};
export const OPTION_SELECT = "id,kind,name,color_hex,sort_order,is_active,revision,updated_at";
export function fail(code: string, message: string, status = 409, details?: Record<string, unknown>): never {
  throw new IntakeServiceError(code, message, status, details);
}
export function toOption(row: OptionRow): ItemOption {
  return itemOptionSchema.parse({ id: row.id, kind: row.kind, name: row.name, colorHex: row.color_hex,
    sortOrder: Number(row.sort_order), isActive: row.is_active, revision: Number(row.revision),
    updatedAt: new Date(row.updated_at).toISOString() });
}
export async function assertReady(tx: QueryExecutor, storeId: string): Promise<void> {
  const row = (await tx.query<{ store_exists: boolean; ready: boolean }>(`SELECT
    EXISTS(SELECT 1 FROM stores WHERE id=$1::uuid) AS store_exists,
    to_regclass('public.native_item_options') IS NOT NULL
      AND to_regclass('public.native_item_option_events') IS NOT NULL AS ready`, [storeId])).rows[0];
  if (!row?.store_exists) fail("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
  if (!row.ready) fail("ITEM_OPTIONS_NOT_READY", "색상·특징 목록 준비가 필요합니다. 기존 직접 입력은 계속 사용할 수 있습니다.", 503);
}

/** Caller owns the transaction. Acquire any required store lock before this ID-ordered shared lock. */
export async function resolveItemOptionSnapshots(tx: QueryExecutor, storeId: string, selections: ItemAttributeSelection[], options: { lock?: boolean } = {}): Promise<ItemAttributeSnapshot[]> {
  const parsed = itemAttributeSelectionsSchema.parse(selections);
  if (parsed.length === 0) return [];
  await assertReady(tx, storeId);
  const rows = (await tx.query<OptionRow>(`SELECT ${OPTION_SELECT} FROM native_item_options
    WHERE store_id=$1::uuid AND id=ANY($2::uuid[]) ORDER BY id ${options.lock === false ? "" : "FOR SHARE"}`, [storeId, parsed.map((selection) => selection.optionId)])).rows;
  const byId = new Map(rows.map((row) => { const option = toOption(row); return [option.id, option] as const; }));
  return parsed.map((selection) => {
    const option = byId.get(selection.optionId);
    if (!option) fail("ITEM_OPTION_NOT_FOUND", "선택한 특징이 목록에 없습니다. 최신 목록에서 다시 선택해 주세요.", 409, { optionId: selection.optionId });
    if (!option.isActive) fail("ITEM_OPTION_INACTIVE", "선택한 특징이 새 접수에서 숨김 처리되었습니다. 최신 목록에서 다시 선택해 주세요.", 409, { optionId: option.id });
    if (option.revision !== selection.expectedRevision) fail("ITEM_OPTION_REVISION_STALE", "선택한 특징의 이름이나 설정이 바뀌었습니다. 최신 내용을 확인한 뒤 다시 선택해 주세요.", 409, { optionId: option.id });
    return itemAttributeSnapshotSchema.parse({ optionId: option.id, kind: option.kind, name: option.name,
      colorHex: option.colorHex, optionRevision: option.revision });
  });
}
