// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from "node:crypto";
import {
  completeItemsSchema,
  type CompleteItemSelection,
  type CompleteItemsInput,
  type CompleteItemsResult,
  type CompletionBlockedReason,
  type CompletionItem,
  type CompletionIntakeResult,
  type SearchCompletionItemsInput,
} from "@/domain/completion-contracts";
import { isTransitionAllowed } from "@/domain/laundry-workflow";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { COMPLETION_PROCESS_LINES_SQL, readCompletionWorkDetails, type CompletionWorkDetailsRow } from "@/server/completion-work-details";
import {
  itemListPhysicalTagColumnSql,
  itemListPriceColumnsSql,
  readItemListCapabilities,
  readItemListPhysicalTagColor,
  readItemListSnapshot,
  readItemListPriceFacts,
  type ItemListPhysicalTagRow,
  type ItemListPriceRow,
} from "@/server/item-list-display";
import { buildOperationalItemSearchCondition } from "@/server/operational-item-search";
import { readTagAssignmentSchema } from "@/device-core/intake-core";
import { displayTagColor } from "@/domain/tag-number-pick";
import { customerColorFromColumn } from "@/domain/customer-color-tags";

export const COMPLETE_SCOPE = "completion-items.complete.v1";

type SearchRow = CompletionWorkDetailsRow & ItemListPriceRow & ItemListPhysicalTagRow & {
  item_id: string;
  intake_id: string;
  intake_no: string;
  customer_id: string;
  customer_name: string;
  customer_phone: string | null;
  tag_assignment_id: string | null;
  tag_label: string | null;
  item_name: string;
  treatment: string | null;
  pending_process_work_count: number | string;
  work_state: CompletionItem["workState"];
  item_updated_at: Date | string;
  intake_version: number | string;
  intake_hold_state: CompletionItem["intakeHoldState"];
  item_hold_state: CompletionItem["itemHoldState"];
  item_shipped_at: Date | string | null;
  created_at: Date | string;
  expected_delivery_date: string | null;
  intake_open_item_count: number | string | null;
  intake_completed_item_count: number | string | null;
  tag_color_code: string | null;
  customer_color: string | null;
};

type LockedItemRow = {
  item_id: string;
  intake_id: string;
  intake_no: string;
  intake_state: "DRAFT" | "CONFIRMED" | "CANCELLED";
  intake_work_state: CompletionIntakeResult["workState"];
  intake_hold_state: "NONE" | "CUSTOMER_CONFIRMATION" | "DAMAGE_REVIEW" | "REWORK";
  intake_cancelled_at: Date | string | null;
  intake_completed_at: Date | string | null;
  item_work_state: CompletionItem["workState"];
  item_hold_state: "NONE" | "CUSTOMER_CONFIRMATION" | "DAMAGE_REVIEW" | "REWORK";
  item_cancelled_at: Date | string | null;
  item_shipped_at: Date | string | null;
  item_updated_at: Date | string;
};

export type CompletionEffects = (
  transaction: QueryExecutor,
  context: {
    storeId: string;
    intake: CompletionIntakeResult;
    idempotencyKey: string;
    occurredAt: string;
  },
) => Promise<CompleteItemsResult["laundryCompleteNotice"]>;

type ActiveTagRow = {
  laundry_item_id: string;
  tag_assignment_id: string;
};

type IdempotencyRow = {
  request_sha256: string;
  response_body: unknown;
};

type AggregateRow = {
  active_item_count: number | string;
  completed_item_count: number | string;
};

function toDateTime(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function canonicalizeSelections(items: CompleteItemSelection[]): CompleteItemSelection[] {
  return items.map((item) => ({
    itemId: item.itemId,
    expectedItemUpdatedAt: new Date(item.expectedItemUpdatedAt).toISOString(),
    expectedWorkState: item.expectedWorkState,
    expectedTagAssignmentId: item.expectedTagAssignmentId,
  })).sort((left, right) => left.itemId.localeCompare(right.itemId));
}

function hashSelections(items: CompleteItemSelection[], bundleIntakeId?: string): string {
  // A request without the bundle marker hashes exactly as before, so its stored keys replay unchanged.
  const value = bundleIntakeId === undefined ? items : { items, bundleIntakeId: bundleIntakeId.toLowerCase() };
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function completionBlockedReason(row: SearchRow): CompletionBlockedReason | null {
  if (row.item_shipped_at !== null) return "ITEM_ALREADY_SHIPPED";
  if (row.intake_hold_state !== "NONE") return "INTAKE_HOLD";
  if (row.item_hold_state !== "NONE") return "ITEM_HOLD";
  if (row.work_state !== "READY" && row.work_state !== "IN_PROCESS") return "WORK_NOT_READY";
  if (!row.tag_assignment_id) return "TAG_MISSING";
  if (Number(row.pending_process_work_count) > 0) return "PROCESS_WORK_PENDING";
  return null;
}

function parseStoredResult(value: unknown): CompleteItemsResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new IntakeServiceError(
      "IDEMPOTENCY_RECORD_BROKEN",
      "기존 완성 처리 결과를 찾을 수 없습니다.",
      500,
    );
  }
  return value as CompleteItemsResult;
}

async function reserveCompletion(
  transaction: QueryExecutor,
  storeId: string,
  idempotencyKey: string,
  hash: string,
): Promise<{ replayed: false } | { replayed: true; result: CompleteItemsResult }> {
  const batchId = randomUUID();
  const inserted = await transaction.query<{ id: string }>(
    `INSERT INTO api_idempotency_keys (
       id, store_id, scope, idempotency_key, request_sha256, resource_type, resource_id
     ) VALUES ($1, $2, $3, $4, $5, 'completion_batch', $1)
     ON CONFLICT (store_id, scope, idempotency_key) DO NOTHING
     RETURNING id`,
    [batchId, storeId, COMPLETE_SCOPE, idempotencyKey, hash],
  );
  if (inserted.rows[0]) return { replayed: false };

  const existing = await transaction.query<IdempotencyRow>(
    `SELECT request_sha256, response_body
     FROM api_idempotency_keys
     WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
    [storeId, COMPLETE_SCOPE, idempotencyKey],
  );
  const record = existing.rows[0];
  if (!record || record.request_sha256 !== hash) {
    throw new IntakeServiceError(
      "IDEMPOTENCY_KEY_REUSED",
      "같은 Idempotency-Key를 다른 완성 요청에 다시 사용할 수 없습니다.",
      409,
    );
  }
  return { replayed: true, result: parseStoredResult(record.response_body) };
}

export class CompletionCore {
  constructor(
    private readonly database: LaundryDatabase,
    private readonly recordEffects?: CompletionEffects,
  ) {}

  async search(storeId: string, input: SearchCompletionItemsInput = {}): Promise<CompletionItem[]> {
    // Older isolated fixtures/releases have no process view. Preserve their
    // base-item read path without inventing or initializing process records.
    const capabilities = (await this.database.query<{ ready: boolean; checklist_ready: boolean }>(
      "SELECT to_regclass('native_effective_item_process_lines') IS NOT NULL AS ready, to_regprocedure('native_item_work_checklist_pending_count(uuid,uuid)') IS NOT NULL AS checklist_ready",
    )).rows[0];
    const hasProcessView = capabilities?.ready === true;
    const hasChecklist = capabilities?.checklist_ready === true;
    const listCapabilities = await readItemListCapabilities(this.database);
    // Display only, as in 출고 (handoff-service): the management tag's stored
    // color when no 번호택 is attached, and the customer's color dot. Older schemas without the column read no color.
    const tagColorColumn = (await readTagAssignmentSchema(this.database)).colorColumn;
    const parameters: unknown[] = [storeId];
    const search = buildOperationalItemSearchCondition(input.query, parameters.length);
    parameters.push(...search.parameters);

    const { result, payments } = await readItemListSnapshot(this.database, storeId, (reader) => reader.query<SearchRow>(
      `SELECT
         item.id AS item_id,
         intake.id AS intake_id,
         intake.intake_no,
         intake.customer_id AS customer_id,
         intake.customer_name_snapshot AS customer_name,
         intake.customer_phone_snapshot AS customer_phone,
         tag.id AS tag_assignment_id,
         tag.tag_label,
         ${tagColorColumn ? "tag.color_code" : "NULL::text"} AS tag_color_code,
         CASE WHEN jsonb_typeof(customer.address_snapshot) = 'object' THEN customer.address_snapshot->>'colorTag' ELSE NULL END AS customer_color,
         item.item_name,
         item.treatment,
         ${hasChecklist ? "native_item_work_checklist_pending_count(item.store_id, item.id)" : "0"} AS pending_process_work_count,
         item.color_or_features,
         to_jsonb(item)->'attribute_snapshot' AS attribute_snapshot,
         to_jsonb(item)->>'price_status_snapshot' AS price_status_snapshot,
         ${hasProcessView ? COMPLETION_PROCESS_LINES_SQL : "'[]'::jsonb"} AS process_lines,
         ${itemListPriceColumnsSql(listCapabilities)},
         ${itemListPhysicalTagColumnSql(listCapabilities)},
         item.work_state,
         item.updated_at AS item_updated_at,
         intake.version AS intake_version,
         intake.hold_state AS intake_hold_state,
         item.hold_state AS item_hold_state,
         item.shipped_at AS item_shipped_at,
         intake.created_at,
         to_char(intake.expected_delivery_date, 'YYYY-MM-DD') AS expected_delivery_date,
         intake_counts.open_item_count AS intake_open_item_count,
         intake_counts.completed_item_count AS intake_completed_item_count
       FROM laundry_items item
       JOIN laundry_intakes intake
         ON intake.id = item.intake_id AND intake.store_id = item.store_id
       LEFT JOIN customers customer
         ON customer.id = intake.customer_id AND customer.store_id = intake.store_id
       CROSS JOIN LATERAL (
         SELECT COUNT(*) FILTER (WHERE sibling.work_state <> 'COMPLETED')::integer AS open_item_count,
                COUNT(*) FILTER (WHERE sibling.work_state = 'COMPLETED')::integer AS completed_item_count
           FROM laundry_items sibling
          WHERE sibling.store_id = item.store_id AND sibling.intake_id = intake.id AND sibling.cancelled_at IS NULL
       ) intake_counts
       LEFT JOIN tag_assignments tag
         ON tag.store_id = item.store_id
        AND tag.laundry_item_id = item.id
        AND tag.released_at IS NULL
       WHERE item.store_id = $1
         AND intake.intake_state = 'CONFIRMED'
         AND intake.cancelled_at IS NULL
         AND item.cancelled_at IS NULL
         AND item.work_state <> 'COMPLETED'
         ${search.condition}
       ORDER BY intake.expected_delivery_date NULLS LAST, intake.created_at, item.item_seq, item.id`,
      parameters,
    ));
    return result.rows.map((row) => {
      const blockedReason = completionBlockedReason(row);
      const intakePayment = payments.get(row.intake_id);
      const priceFacts = readItemListPriceFacts(row);
      const physicalTagColor = readItemListPhysicalTagColor(row);
      // The color the row's 택 shows (display only, the same rule as 출고): the attached 번호택's, else the stored one; null
      // (no color recorded) draws the default 흰색 dot instead of '색 미확인'. No tag, no color.
      const tagColor = row.tag_label === null ? undefined : displayTagColor(
        listCapabilities.physicalTags ? row.physical_tag_color : undefined, tagColorColumn ? row.tag_color_code : undefined);
      const customerColor = customerColorFromColumn(row.customer_color);
      return {
        itemId: row.item_id,
        intakeId: row.intake_id,
        intakeNo: row.intake_no,
        customerId: row.customer_id,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        tagLabel: row.tag_label,
        tagAssignmentId: row.tag_assignment_id,
        itemName: row.item_name,
        treatment: row.treatment,
        pendingProcessWorkCount: Number(row.pending_process_work_count),
        ...readCompletionWorkDetails(row),
        workState: row.work_state,
        itemUpdatedAt: new Date(row.item_updated_at).toISOString(),
        intakeVersion: Number(row.intake_version),
        intakeHoldState: row.intake_hold_state,
        itemHoldState: row.item_hold_state,
        itemShippedAt: toDateTime(row.item_shipped_at),
        canComplete: blockedReason === null,
        completionBlockedReason: blockedReason,
        createdAt: new Date(row.created_at).toISOString(),
        expectedDeliveryDate: row.expected_delivery_date,
        ...(row.intake_open_item_count !== null && row.intake_open_item_count !== undefined ? {
          intakeOpenItemCount: Number(row.intake_open_item_count),
          intakeCompletedItemCount: Number(row.intake_completed_item_count ?? 0),
        } : {}),
        ...(priceFacts ? { priceFacts } : {}),
        ...(intakePayment ? { intakePayment } : {}),
        ...(physicalTagColor ? { physicalTagColor } : {}),
        ...(tagColor !== undefined ? { tagColor } : {}),
        ...(customerColor ? { customerColor } : {}),
      };
    });
  }

  async complete(
    storeId: string,
    input: CompleteItemsInput,
    idempotencyKey: string,
  ): Promise<{ completion: CompleteItemsResult; replayed: boolean }> {
    const parsed = completeItemsSchema.parse(input);
    const canonicalItems = canonicalizeSelections(parsed.items);
    const canonicalItemIds = canonicalItems.map((item) => item.itemId);
    const expectedByItemId = new Map(canonicalItems.map((item) => [item.itemId, item]));
    const bundleIntakeId = parsed.bundleIntakeId?.toLowerCase();
    const requestHash = hashSelections(canonicalItems, bundleIntakeId);

    return this.database.transaction(async (transaction) => {
      const storeLock = await transaction.query<{ id: string }>(
        "SELECT id FROM stores WHERE id = $1 FOR UPDATE",
        [storeId],
      );
      if (!storeLock.rows[0]) {
        throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
      }

      const reservation = await reserveCompletion(transaction, storeId, idempotencyKey, requestHash);
      if (reservation.replayed) {
        return { completion: reservation.result, replayed: true };
      }

      const locked = await transaction.query<LockedItemRow>(
        `SELECT
           item.id AS item_id,
           intake.id AS intake_id,
           intake.intake_no,
           intake.intake_state,
           intake.work_state AS intake_work_state,
           intake.hold_state AS intake_hold_state,
           intake.cancelled_at AS intake_cancelled_at,
           intake.completed_at AS intake_completed_at,
           item.work_state AS item_work_state,
           item.hold_state AS item_hold_state,
           item.cancelled_at AS item_cancelled_at,
           item.shipped_at AS item_shipped_at,
           item.updated_at AS item_updated_at
         FROM laundry_items item
         JOIN laundry_intakes intake
           ON intake.id = item.intake_id AND intake.store_id = item.store_id
         WHERE item.store_id = $1 AND item.id = ANY($2::uuid[])
         ORDER BY item.id
         FOR UPDATE OF item, intake`,
        [storeId, canonicalItemIds],
      );

      if (locked.rows.length !== canonicalItemIds.length) {
        throw new IntakeServiceError(
          "COMPLETION_ITEMS_NOT_FOUND",
          "선택한 완성 품목을 찾을 수 없습니다.",
          404,
        );
      }
      // 완성 '묶음 완료' (older clients' kept requests only): the marker names the one intake every completed item belongs
      // to (same store, read under lock).
      if (bundleIntakeId !== undefined && locked.rows.some((row) => row.intake_id.toLowerCase() !== bundleIntakeId)) {
        throw new IntakeServiceError(
          "COMPLETION_BUNDLE_INTAKE_MISMATCH",
          "묶음 완료는 한 접수의 품목만 완성할 수 있습니다. 목록을 다시 불러와 주세요.",
          409,
        );
      }

      const activeTags = await transaction.query<ActiveTagRow>(
        `SELECT laundry_item_id, id AS tag_assignment_id
         FROM tag_assignments
         WHERE store_id = $1
           AND laundry_item_id = ANY($2::uuid[])
           AND released_at IS NULL
         ORDER BY laundry_item_id, id
         FOR UPDATE`,
        [storeId, canonicalItemIds],
      );
      const activeTagByItemId = new Map(activeTags.rows.map((row) => (
        [row.laundry_item_id, row.tag_assignment_id]
      )));
      const staleSelection = locked.rows.find((row) => {
        const expected = expectedByItemId.get(row.item_id);
        return !expected
          || new Date(row.item_updated_at).toISOString() !== expected.expectedItemUpdatedAt
          || row.item_work_state !== expected.expectedWorkState
          || activeTagByItemId.get(row.item_id) !== expected.expectedTagAssignmentId;
      });
      if (staleSelection) {
        throw new IntakeServiceError(
          "STALE_COMPLETION_SELECTION",
          "선택 후 품목 상태 또는 택번호가 바뀌었습니다. 목록을 새로고침한 뒤 다시 선택해 주세요.",
          409,
        );
      }

      const cancelled = locked.rows.find((row) => row.item_cancelled_at !== null);
      if (cancelled) {
        throw new IntakeServiceError(
          "COMPLETION_ITEM_CANCELLED",
          "취소된 품목은 완성 처리할 수 없습니다.",
          409,
        );
      }
      const cancelledIntake = locked.rows.find((row) => row.intake_cancelled_at !== null);
      if (cancelledIntake) {
        throw new IntakeServiceError(
          "COMPLETION_INTAKE_CANCELLED",
          "취소된 접수의 품목은 완성 처리할 수 없습니다.",
          409,
        );
      }
      const unconfirmed = locked.rows.find((row) => row.intake_state !== "CONFIRMED");
      if (unconfirmed) {
        throw new IntakeServiceError(
          "COMPLETION_ITEM_NOT_CONFIRMED",
          "확정된 접수의 품목만 완성 처리할 수 있습니다.",
          409,
        );
      }
      const onHold = locked.rows.find((row) => (
        row.intake_hold_state !== "NONE" || row.item_hold_state !== "NONE"
      ));
      if (onHold) {
        throw new IntakeServiceError(
          "COMPLETION_ITEM_ON_HOLD",
          "보류 중인 품목은 완성 처리할 수 없습니다.",
          409,
        );
      }
      const alreadyShipped = locked.rows.find((row) => row.item_shipped_at !== null);
      if (alreadyShipped) {
        throw new IntakeServiceError(
          "COMPLETION_ITEM_ALREADY_SHIPPED",
          "이미 인도된 품목은 완성 처리할 수 없습니다.",
          409,
        );
      }
      const alreadyCompleted = locked.rows.find((row) => row.item_work_state === "COMPLETED");
      if (alreadyCompleted) {
        throw new IntakeServiceError(
          "COMPLETION_ITEM_ALREADY_COMPLETED",
          "이미 완성된 품목이 포함되어 있습니다. 목록을 새로고침해 주세요.",
          409,
        );
      }
      const invalidTransition = locked.rows.find((row) => (
        !isTransitionAllowed("work", row.item_work_state, "COMPLETED")
      ));
      if (invalidTransition) {
        throw new IntakeServiceError(
          "COMPLETION_ITEM_STATE_INVALID",
          "현재 작업 상태에서는 품목을 완성 처리할 수 없습니다.",
          409,
        );
      }

      // Read after the existing store/item locks. The DB trigger also protects
      // older clients; legacy databases without explicit checklists stay compatible.
      const hasChecklist = (await transaction.query<{ ready: boolean }>(
        "SELECT to_regprocedure('native_item_work_checklist_pending_count(uuid,uuid)') IS NOT NULL AS ready",
      )).rows[0]?.ready === true;
      if (hasChecklist) {
        const pending = await transaction.query<{ item_id: string }>(
          "SELECT id AS item_id FROM laundry_items WHERE store_id = $1 AND id = ANY($2::uuid[]) AND native_item_work_checklist_pending_count(store_id, id) > 0",
          [storeId, canonicalItemIds],
        );
        if (pending.rows.length) throw new IntakeServiceError("COMPLETION_PROCESS_WORK_PENDING", "등록한 작업이 남아 있습니다. 작업 체크에서 남은 작업을 확인한 뒤 완성해 주세요.", 409);
      }

      const completedAt = new Date().toISOString();
      await transaction.query(
        `UPDATE laundry_items
         SET work_state = 'COMPLETED', completed_at = $3::timestamptz, updated_at = $3::timestamptz
         WHERE store_id = $1 AND id = ANY($2::uuid[])`,
        [storeId, canonicalItemIds, completedAt],
      );

      for (const item of locked.rows) {
        await transaction.query(
          `INSERT INTO status_events (
             id, store_id, intake_id, laundry_item_id, event_type, idempotency_key,
             before_state, after_state, actor_role
           ) VALUES ($1, $2, $3, $4, 'ITEM_COMPLETED', $5, $6::jsonb, $7::jsonb, 'LOCAL_API')`,
          [
            randomUUID(),
            storeId,
            item.intake_id,
            item.item_id,
            `${COMPLETE_SCOPE}:${idempotencyKey}:item:${item.item_id}`,
            JSON.stringify({ workState: item.item_work_state }),
            JSON.stringify({ workState: "COMPLETED", completedAt }),
          ],
        );
      }

      const intakeBefore = new Map<string, LockedItemRow>();
      for (const item of locked.rows) intakeBefore.set(item.intake_id, item);
      const intakeResults: CompletionIntakeResult[] = [];
      const laundryCompleteNotices: NonNullable<CompleteItemsResult["laundryCompleteNotices"]> = [];
      let laundryCompleteNotice: CompleteItemsResult["laundryCompleteNotice"];
      for (const [intakeId, before] of [...intakeBefore.entries()].sort((a, b) => (
        a[1].intake_no.localeCompare(b[1].intake_no) || a[0].localeCompare(b[0])
      ))) {
        const aggregate = await transaction.query<AggregateRow>(
          `SELECT
             COUNT(*)::integer AS active_item_count,
             COUNT(*) FILTER (WHERE work_state = 'COMPLETED')::integer AS completed_item_count
           FROM laundry_items
           WHERE store_id = $1 AND intake_id = $2 AND cancelled_at IS NULL`,
          [storeId, intakeId],
        );
        const activeItemCount = Number(aggregate.rows[0]?.active_item_count ?? 0);
        const completedItemCount = Number(aggregate.rows[0]?.completed_item_count ?? 0);
        const allCompleted = activeItemCount > 0 && completedItemCount === activeItemCount;
        const workState = allCompleted ? "COMPLETED" : "IN_PROCESS";
        const intakeCompletedAt = allCompleted ? completedAt : null;

        if (!isTransitionAllowed("work", before.intake_work_state, workState)) {
          throw new IntakeServiceError(
            "COMPLETION_INTAKE_STATE_INVALID",
            "현재 접수 작업 상태에서는 완성 처리할 수 없습니다.",
            409,
          );
        }

        await transaction.query(
          `UPDATE laundry_intakes
           SET work_state = $3,
               completed_at = $4::timestamptz,
               updated_at = $5::timestamptz,
               version = version + 1
           WHERE store_id = $1 AND id = $2`,
          [storeId, intakeId, workState, intakeCompletedAt, completedAt],
        );
        await transaction.query(
          `INSERT INTO status_events (
             id, store_id, intake_id, event_type, idempotency_key,
             before_state, after_state, actor_role
           ) VALUES ($1, $2, $3, 'INTAKE_WORK_STATE_UPDATED', $4, $5::jsonb, $6::jsonb, 'LOCAL_API')`,
          [
            randomUUID(),
            storeId,
            intakeId,
            `${COMPLETE_SCOPE}:${idempotencyKey}:intake:${intakeId}`,
            JSON.stringify({
              workState: before.intake_work_state,
              completedAt: toDateTime(before.intake_completed_at),
            }),
            JSON.stringify({ workState, completedAt: intakeCompletedAt, activeItemCount, completedItemCount }),
          ],
        );
        const intakeResult: CompletionIntakeResult = {
          intakeId,
          intakeNo: before.intake_no,
          workState,
          completedAt: intakeCompletedAt,
          completedItemCount,
          activeItemCount,
        };
        const notice = await this.recordEffects?.(transaction, {
          storeId,
          intake: intakeResult,
          idempotencyKey,
          occurredAt: completedAt,
        });
        const matchesBundle = bundleIntakeId !== undefined && intakeId.toLowerCase() === bundleIntakeId;
        if (notice) {
          laundryCompleteNotices.push(notice);
          if (matchesBundle) laundryCompleteNotice = notice;
        } else if (this.recordEffects && matchesBundle && !allCompleted) {
          // An older managed client's kept bundle request still reads its single outcome.
          laundryCompleteNotice = { intakeId, status: "NOT_COMPLETE", recordedAt: null };
        }
        intakeResults.push(intakeResult);
      }

      const completion: CompleteItemsResult = {
        completedItemIds: canonicalItemIds,
        intakes: intakeResults,
        ...(laundryCompleteNotices.length > 0 ? { laundryCompleteNotices } : {}),
        ...(laundryCompleteNotice ? { laundryCompleteNotice } : {}),
      };
      await transaction.query(
        `UPDATE api_idempotency_keys
         SET response_body = $4::jsonb
         WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
        [storeId, COMPLETE_SCOPE, idempotencyKey, JSON.stringify(completion)],
      );
      return { completion, replayed: false };
    });
  }
}
