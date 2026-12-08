// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from "node:crypto";

import {
  handoffActionInputSchema,
  handoffCorrectionInputSchema,
  type HandoffActionInput,
  type HandoffActionResult,
  type HandoffBlockedReason,
  type HandoffHoldState,
  type HandoffIntakeResult,
  type HandoffItem,
  type HandoffItemWorkState,
  type HandoffPaymentState,
  type HandoffCorrectionInput,
  type HandoffCorrectionResult,
  type OutboundHandoffMethod,
  type PhysicalCustodyState,
  type SearchHandoffItemsInput,
} from "@/domain/handoff-contracts";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { isTransitionAllowed } from "@/domain/laundry-workflow";
import { COMPLETION_PROCESS_LINES_SQL, type CompletionWorkDetailsRow } from "@/server/completion-work-details";
import { IntakeServiceError } from "@/server/errors";
import { laundryItemSheetColumnsReady } from "@/server/garment-sheet-columns";
import {
  itemListPhysicalTagColumnSql,
  itemListPriceColumnsSql,
  readItemListCapabilities,
  readItemListPriceFacts,
  readItemListWorkDetails,
  toListIntakePayment,
  type ItemListCapabilities,
  type ItemListPhysicalTagRow,
  type ItemListPriceRow,
} from "@/server/item-list-display";
import { readTagAssignmentSchema } from "@/device-core/intake-core";
import { displayTagColor } from "@/domain/tag-number-pick";
import { readPaymentHandoffSummaries, readPaymentListFacts } from "@/server/payment-service";
import type { ReceivableDisplay } from "@/domain/receivable-display";
import { customerColorFromColumn } from "@/domain/customer-color-tags";
import { safeErrorMetadata } from "@/server/safe-error-log";
import { buildOperationalItemSearchCondition } from "@/server/operational-item-search";
import { assertItemsOutsideLocker, readLockerHandoffRows } from "./locker-handoff-service";
import { createOrderHubOutboxEventKey } from "@/server/orderhub-outbox-event-key";
import {
  ORDERHUB_DELIVERY_EXPORTED_EVENT,
  queueOrderHubIntakeEvent,
  readOrderHubSyncOrderId,
} from "@/server/orderhub-intake-sync";

const HANDOFF_ACTION_SCOPE = "handoff-items.action.v1";
const HANDOFF_CORRECTION_SCOPE = "handoff-items.correction.v1";

// the display-only shared list columns ride in the same read (never in a request body).
type SearchRow = CompletionWorkDetailsRow & ItemListPriceRow & ItemListPhysicalTagRow & {
  intake_created_at: Date | string;
  item_id: string;
  intake_id: string;
  intake_no: string;
  customer_id: string;
  customer_name: string;
  customer_phone: string | null;
  /** the joined customer's address_snapshot.colorTag, display only. */
  customer_color: string | null;
  tag_assignment_id: string | null;
  tag_label: string | null;
  /** D③-2: display only, tag_assignments.color_code of the one active tag (NULL before e2-0008 or with no color). */
  tag_color_code: string | null;
  active_tag_count: number | string;
  item_name: string;
  treatment: string | null;
  completed_at: Date | string | null;
  expected_delivery_date: string | null;
  item_updated_at: Date | string;
  process_check_pending_count: number | string;
  item_work_state: HandoffItemWorkState;
  item_hold_state: HandoffHoldState;
  intake_version: number | string;
  intake_hold_state: HandoffHoldState;
  payment_state: HandoffPaymentState;
  storage_location_id: string | null;
  storage_location_code: string | null;
  storage_location_label: string | null;
  storage_revision: number | string;
  intake_handoff_method: OutboundHandoffMethod;
  item_handoff_method_override: Exclude<OutboundHandoffMethod, "UNDECIDED"> | null;
  effective_handoff_method: OutboundHandoffMethod;
  custody_state: PhysicalCustodyState;
  handed_off_at: Date | string | null;
  handoff_revision: number | string;
  orderhub_linked: boolean;
  store_delivery_source: boolean;
  orderhub_delivery_exported: boolean;
  /** Display only (무인함 (다)): the same locker-collection proof the intake history reads. */
  locker_collection: boolean;
};

type LockedItemRow = {
  item_id: string;
  intake_id: string;
  intake_no: string;
  customer_id: string;
  intake_state: "DRAFT" | "CONFIRMED" | "CANCELLED";
  intake_cancelled_at: Date | string | null;
  intake_version: number | string;
  intake_hold_state: HandoffHoldState;
  intake_payment_state: HandoffPaymentState;
  intake_shipped_at: Date | string | null;
  intake_handoff_method: OutboundHandoffMethod;
  intake_work_state: HandoffItemWorkState;
  intake_completed_at: Date | string | null;
  item_work_state: HandoffItemWorkState;
  item_hold_state: HandoffHoldState;
  item_completed_at: Date | string | null;
  item_cancelled_at: Date | string | null;
  item_shipped_at: Date | string | null;
  item_updated_at: Date | string;
  /** Exact microseconds; 051 compares item_updated_at_before to item.updated_at exactly. */
  item_updated_at_exact: string;
  storage_location_id: string | null;
  stored_at: Date | string | null;
  storage_revision: number | string;
  item_handoff_method_override: Exclude<OutboundHandoffMethod, "UNDECIDED"> | null;
  effective_handoff_method: OutboundHandoffMethod;
  custody_state: PhysicalCustodyState;
  handed_off_at: Date | string | null;
  handoff_revision: number | string;
  orderhub_linked: boolean;
  store_delivery_source: boolean;
  intake_source: string;
  source_order_id: string | null;
};

type ActiveTagRow = {
  laundry_item_id: string;
  tag_assignment_id: string;
  tag_label: string;
};

type LockedLocationRow = {
  id: string;
  code: string;
  label: string;
};

type AggregateRow = {
  active_item_count: number | string;
  handed_off_item_count: number | string;
};

type LockedCorrectionRow = {
  item_id: string;
  intake_id: string;
  intake_no: string;
  intake_state: "DRAFT" | "CONFIRMED" | "CANCELLED";
  intake_cancelled_at: Date | string | null;
  intake_version: number | string;
  intake_payment_state: HandoffPaymentState;
  intake_shipped_at: Date | string | null;
  item_work_state: HandoffItemWorkState;
  item_completed_at: Date | string | null;
  item_cancelled_at: Date | string | null;
  item_updated_at: Date | string;
  intake_handoff_method: OutboundHandoffMethod;
  item_handoff_method_override: Exclude<OutboundHandoffMethod, "UNDECIDED"> | null;
  effective_handoff_method: OutboundHandoffMethod;
  custody_state: PhysicalCustodyState;
  handed_off_at: Date | string | null;
  handoff_revision: number | string;
  item_shipped_at: Date | string | null;
  storage_location_id: string | null;
  stored_at: Date | string | null;
  storage_revision: number | string;
};

type PreviousCustomerHandoffRow = {
  tag_assignment_id: string;
  action: string;
  handoff_revision: number | string;
  occurred_at_exact: string;
};

type IntakeCustodyRow = {
  item_id: string;
  intake_id: string;
  work_state: HandoffItemWorkState;
  completed_at: Date | string | null;
  custody_state: PhysicalCustodyState;
  handed_off_at: Date | string | null;
};

// No outbound OrderHub link model exists in this service. Do not use its
// compatibility orderhub_linked placeholder as proof of a locally owned intake.
const STORE_DELIVERY_SOURCE_SQL = "(intake.source IN ('WALK_IN', 'PHONE') AND intake.source_order_id IS NULL)";
/** G2: the intake's delivery export is its outbox row, which is never deleted. */
const ORDERHUB_DELIVERY_EXPORTED_SQL = `EXISTS(SELECT 1 FROM integration_outbox export WHERE export.store_id=intake.store_id
           AND export.intake_id=intake.id AND export.event_type='${ORDERHUB_DELIVERY_EXPORTED_EVENT}')`;
/**
 * 무인함 (다) 표시만: the intake was recorded through the locker app, read from the
 * same store-scoped idempotency ticket the intake history uses (intake-history-service). Display only; nothing writes it here.
 */
const LOCKER_COLLECTION_SQL = `EXISTS(SELECT 1 FROM api_idempotency_keys ticket WHERE ticket.store_id=intake.store_id
           AND ticket.scope='intake.locker-collection.v1' AND ticket.resource_type='locker_intake' AND ticket.resource_id=intake.id)`;

type IdempotencyRow = {
  request_sha256: string;
  response_body: unknown;
};

function toDateTime(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

type RestoredHandoffMethod = {
  override: Exclude<OutboundHandoffMethod, "UNDECIDED"> | null;
  effectiveHandoffMethod: OutboundHandoffMethod;
  source: "ITEM_HANDOFF_RECORDED_BEFORE_STATE" | "FALLBACK_STORE_PICKUP_WITHOUT_EVIDENCE";
};

const RESTORABLE_OUTBOUND_METHODS = new Set<OutboundHandoffMethod>([
  "UNDECIDED",
  "STORE_PICKUP",
  "ORDERHUB_DELIVERY",
  "LOCKER",
]);

/**
 * Restores the pre-handoff item method from the exact paired ITEM_HANDOFF_RECORDED before_state.
 * When audit proof is unavailable or an older UNDECIDED intake changed default, keeps concrete STORE_PICKUP
 * rather than guessing LOCKER/ORDERHUB_DELIVERY without evidence.
 */
function resolveRestoredHandoffMethod(
  priorStatusRows: readonly { before_state: unknown }[],
  intakeHandoffMethod: OutboundHandoffMethod,
): RestoredHandoffMethod {
  if (priorStatusRows.length === 1 && priorStatusRows[0]?.before_state && typeof priorStatusRows[0].before_state === "object") {
    const recorded = (priorStatusRows[0].before_state as { effectiveHandoffMethod?: unknown }).effectiveHandoffMethod;
    if (typeof recorded === "string" && RESTORABLE_OUTBOUND_METHODS.has(recorded as OutboundHandoffMethod)) {
      const priorEffective = recorded as OutboundHandoffMethod;
      if (priorEffective === intakeHandoffMethod) {
        return {
          override: null,
          effectiveHandoffMethod: priorEffective,
          source: "ITEM_HANDOFF_RECORDED_BEFORE_STATE",
        };
      }
      if (priorEffective !== "UNDECIDED") {
        return {
          override: priorEffective,
          effectiveHandoffMethod: priorEffective,
          source: "ITEM_HANDOFF_RECORDED_BEFORE_STATE",
        };
      }
      return {
        override: "STORE_PICKUP",
        effectiveHandoffMethod: "STORE_PICKUP",
        source: "ITEM_HANDOFF_RECORDED_BEFORE_STATE",
      };
    }
  }
  return {
    override: "STORE_PICKUP",
    effectiveHandoffMethod: "STORE_PICKUP",
    source: "FALLBACK_STORE_PICKUP_WITHOUT_EVIDENCE",
  };
}

function canonicalize(input: HandoffActionInput): HandoffActionInput {
  return {
    action: input.action,
    ...(input.customerHandoffMode ? { customerHandoffMode: input.customerHandoffMode } : {}),
    items: [...input.items]
      .sort((left, right) => left.itemId.localeCompare(right.itemId))
      .map((item) => ({
        ...item,
        expectedItemUpdatedAt: new Date(item.expectedItemUpdatedAt).toISOString(),
        expectedHandedOffAt: item.expectedHandedOffAt
          ? new Date(item.expectedHandedOffAt).toISOString()
          : null,
      })),
  };
}

function canonicalizeCorrection(input: HandoffCorrectionInput): HandoffCorrectionInput {
  return {
    action: input.action,
    reason: input.reason,
    item: {
      ...input.item,
      expectedItemUpdatedAt: new Date(input.item.expectedItemUpdatedAt).toISOString(),
      expectedHandedOffAt: new Date(input.item.expectedHandedOffAt).toISOString(),
    },
  };
}

function requestHash(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function scopedEventKey(kind: string, idempotencyKey: string, itemId: string): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([HANDOFF_ACTION_SCOPE, kind, idempotencyKey, itemId]))
    .digest("hex");
  return `sha256:${digest}`;
}

function parseStoredResult(value: unknown): HandoffActionResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new IntakeServiceError(
      "IDEMPOTENCY_RECORD_BROKEN",
      "기존 인도 처리 결과를 찾을 수 없습니다.",
      500,
    );
  }
  return value as HandoffActionResult;
}

function parseStoredCorrection(value: unknown): HandoffCorrectionResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new IntakeServiceError(
      "IDEMPOTENCY_RECORD_BROKEN",
      "기존 고객 인도 정정 결과를 찾을 수 없습니다.",
      500,
    );
  }
  return value as HandoffCorrectionResult;
}

async function reserveAction(
  transaction: QueryExecutor,
  storeId: string,
  idempotencyKey: string,
  hash: string,
): Promise<{ replayed: false } | { replayed: true; result: HandoffActionResult }> {
  const batchId = randomUUID();
  const inserted = await transaction.query<{ id: string }>(
    `INSERT INTO api_idempotency_keys (
       id, store_id, scope, idempotency_key, request_sha256, resource_type, resource_id
     ) VALUES ($1, $2, $3, $4, $5, 'handoff_batch', $1)
     ON CONFLICT (store_id, scope, idempotency_key) DO NOTHING
     RETURNING id`,
    [batchId, storeId, HANDOFF_ACTION_SCOPE, idempotencyKey, hash],
  );
  if (inserted.rows[0]) return { replayed: false };

  const existing = await transaction.query<IdempotencyRow>(
    `SELECT request_sha256, response_body
       FROM api_idempotency_keys
      WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
    [storeId, HANDOFF_ACTION_SCOPE, idempotencyKey],
  );
  const record = existing.rows[0];
  if (!record || record.request_sha256 !== hash) {
    throw new IntakeServiceError(
      "IDEMPOTENCY_KEY_REUSED",
      "같은 Idempotency-Key를 다른 인도 요청에 다시 사용할 수 없습니다.",
      409,
    );
  }
  return { replayed: true, result: parseStoredResult(record.response_body) };
}

async function reserveCorrection(
  transaction: QueryExecutor,
  storeId: string,
  idempotencyKey: string,
  hash: string,
  itemId: string,
): Promise<{ replayed: false } | { replayed: true; result: HandoffCorrectionResult }> {
  const inserted = await transaction.query<{ id: string }>(
    `INSERT INTO api_idempotency_keys (
       id, store_id, scope, idempotency_key, request_sha256, resource_type, resource_id
     ) VALUES ($1, $2, $3, $4, $5, 'handoff_correction', $6)
     ON CONFLICT (store_id, scope, idempotency_key) DO NOTHING
     RETURNING id`,
    [randomUUID(), storeId, HANDOFF_CORRECTION_SCOPE, idempotencyKey, hash, itemId],
  );
  if (inserted.rows[0]) return { replayed: false };

  const existing = await transaction.query<IdempotencyRow>(
    `SELECT request_sha256, response_body
       FROM api_idempotency_keys
      WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
    [storeId, HANDOFF_CORRECTION_SCOPE, idempotencyKey],
  );
  const record = existing.rows[0];
  if (!record || record.request_sha256 !== hash) {
    throw new IntakeServiceError(
      "IDEMPOTENCY_KEY_REUSED",
      "같은 Idempotency-Key를 다른 고객 인도 정정에 다시 사용할 수 없습니다.",
      409,
    );
  }
  return { replayed: true, result: parseStoredCorrection(record.response_body) };
}

/** Counter#53: a READY/IN_PROCESS item the customer handoff completes in the same transaction (051 proof). */
function autoCompletesOnHandoff(workState: HandoffItemWorkState): boolean {
  return workState === "READY" || workState === "IN_PROCESS";
}

/**
 * The handoff list and writer also run on schemas before 044/051 (rollback and older-store compatibility).
 * Auto-completion exists only where both the process-checklist function and the 051 proof are present.
 */
async function autoCompletionSupported(executor: QueryExecutor): Promise<boolean> {
  const result = await executor.query<{ supported: boolean }>(
    `SELECT to_regprocedure('native_item_work_checklist_pending_count(uuid,uuid)') IS NOT NULL
        AND to_regprocedure('prepare_native_handoff_auto_completion()') IS NOT NULL AS supported`,
  );
  return result.rows[0]?.supported === true;
}

function blockers(row: SearchRow): HandoffBlockedReason[] {
  const blocked: HandoffBlockedReason[] = [];
  if (row.intake_hold_state !== "NONE") blocked.push("INTAKE_HOLD");
  if (row.item_hold_state !== "NONE") blocked.push("ITEM_HOLD");
  if (Number(row.active_tag_count) !== 1) blocked.push("TAG_MISSING");
  if (autoCompletesOnHandoff(row.item_work_state)) {
    // Never stored, so no location is required; the checklist rule is not bypassed.
    if (Number(row.process_check_pending_count) !== 0) blocked.push("PROCESS_CHECK_PENDING");
  } else if (row.storage_location_id === null) blocked.push("STORAGE_MISSING");
  return blocked;
}

export class HandoffService {
  constructor(
    private readonly database: LaundryDatabase,
    private readonly readHandoffSyncOrderId = readOrderHubSyncOrderId,
  ) {}

  async search(storeId: string, input: SearchHandoffItemsInput = {}): Promise<HandoffItem[]> {
    const parameters: unknown[] = [storeId];
    let customerCondition = "";
    if (input.customerId) {
      parameters.push(input.customerId);
      customerCondition = `AND intake.customer_id = $${parameters.length}::uuid`;
    }
    const search = buildOperationalItemSearchCondition(input.query, parameters.length, true);
    parameters.push(...search.parameters);

    // D③-2: display-only tag color columns. The 번호택 column reads nothing on a database without
    // physical_tag_records (049), and tag_assignments.color_code is read only where e2-0008 added it.
    const searchQuery = (autoSupported: boolean, listCapabilities: ItemListCapabilities, tagColorColumn: boolean) =>
      `SELECT
         intake.created_at AS intake_created_at,
         item.color_or_features,
         to_jsonb(item)->'attribute_snapshot' AS attribute_snapshot,
         to_jsonb(item)->>'price_status_snapshot' AS price_status_snapshot,
         ${listCapabilities.processView ? COMPLETION_PROCESS_LINES_SQL : "'[]'::jsonb"} AS process_lines,
         ${itemListPriceColumnsSql(listCapabilities)},
         ${itemListPhysicalTagColumnSql(listCapabilities)},
         CASE WHEN tag.active_tag_count = 1 THEN tag.tag_color_code ELSE NULL END AS tag_color_code,
         item.id AS item_id,
         intake.id AS intake_id,
         intake.intake_no,
         intake.customer_id,
         intake.customer_name_snapshot AS customer_name,
         intake.customer_phone_snapshot AS customer_phone,
         CASE WHEN jsonb_typeof(customer.address_snapshot) = 'object' THEN customer.address_snapshot->>'colorTag' ELSE NULL END AS customer_color,
         CASE WHEN tag.active_tag_count = 1 THEN tag.tag_assignment_id ELSE NULL END AS tag_assignment_id,
         CASE WHEN tag.active_tag_count = 1 THEN tag.tag_label ELSE NULL END AS tag_label,
         tag.active_tag_count,
         item.item_name,
         item.treatment,
         item.completed_at,
         to_char(intake.expected_delivery_date, 'YYYY-MM-DD') AS expected_delivery_date,
         item.updated_at AS item_updated_at,
         item.work_state AS item_work_state,
         item.hold_state AS item_hold_state,
         ${autoSupported ? `CASE WHEN item.work_state IN ('READY', 'IN_PROCESS')
           THEN native_item_work_checklist_pending_count(item.store_id, item.id) ELSE 0 END` : "0"} AS process_check_pending_count,
         intake.version AS intake_version,
         intake.hold_state AS intake_hold_state,
         intake.payment_state,
         item.storage_location_id,
         location.code AS storage_location_code,
         location.label AS storage_location_label,
         item.storage_revision,
         intake.outbound_handoff_method AS intake_handoff_method,
         item.handoff_method_override AS item_handoff_method_override,
         COALESCE(item.handoff_method_override, intake.outbound_handoff_method) AS effective_handoff_method,
         item.custody_state,
         item.handed_off_at,
         item.handoff_revision,
         false AS orderhub_linked,
         ${STORE_DELIVERY_SOURCE_SQL} AS store_delivery_source,
         ${ORDERHUB_DELIVERY_EXPORTED_SQL} AS orderhub_delivery_exported,
         ${LOCKER_COLLECTION_SQL} AS locker_collection
       FROM laundry_items item
       JOIN laundry_intakes intake
         ON intake.id = item.intake_id AND intake.store_id = item.store_id
       JOIN customers customer
         ON customer.id = intake.customer_id AND customer.store_id = intake.store_id
       LEFT JOIN storage_locations location
         ON location.id = item.storage_location_id AND location.store_id = item.store_id
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::integer AS active_tag_count,
           (array_agg(active_tag.id ORDER BY active_tag.id))[1] AS tag_assignment_id,
           (array_agg(active_tag.tag_label ORDER BY active_tag.id))[1] AS tag_label,
           ${tagColorColumn ? "(array_agg(active_tag.color_code ORDER BY active_tag.id))[1]" : "NULL::text"} AS tag_color_code
         FROM tag_assignments active_tag
         WHERE active_tag.store_id = item.store_id
           AND active_tag.laundry_item_id = item.id
           AND active_tag.released_at IS NULL
       ) tag ON true
       WHERE item.store_id = $1
         AND intake.intake_state = 'CONFIRMED'
         AND intake.cancelled_at IS NULL
         AND item.cancelled_at IS NULL
         AND (
           (item.work_state = 'COMPLETED' AND item.completed_at IS NOT NULL)
           -- Counter#53: never-stored, never-handed-off store-pickup work the customer
           -- handoff completes. Delivery and uninspected items stay off this list.
           ${autoSupported ? `OR (item.work_state IN ('READY', 'IN_PROCESS') AND item.completed_at IS NULL
             AND COALESCE(item.handoff_method_override, intake.outbound_handoff_method) <> 'ORDERHUB_DELIVERY'
             AND item.handoff_revision = 0 AND item.storage_revision = 0
             AND item.storage_location_id IS NULL AND item.stored_at IS NULL)` : ""}
         )
         AND item.custody_state = 'STORE'
         AND item.handed_off_at IS NULL
         AND item.shipped_at IS NULL
         ${customerCondition}
         ${search.condition}
       ORDER BY
         intake.expected_delivery_date NULLS LAST,
         item.completed_at,
         intake.created_at,
         intake.intake_no,
         item.item_seq,
         item.id`;
    const { rows, nativePayments, receivables, lockerRows, listCapabilities, tagColorColumn } = await this.database.transaction(async (transaction) => {
      // Physical review facts and native payment facts must describe the same
      // instant, even if another device records a refund between these reads.
      await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const listCapabilities = await readItemListCapabilities(transaction);
      const tagColorColumn = (await readTagAssignmentSchema(transaction)).colorColumn;
      const result = await transaction.query<SearchRow>(searchQuery(
        await autoCompletionSupported(transaction), listCapabilities, tagColorColumn,
      ), parameters);
      let nativePayments: Awaited<ReturnType<typeof readPaymentHandoffSummaries>> = null;
      let receivables: ReadonlyMap<string, ReceivableDisplay> | null = null;
      // Native money is reference information, not a physical-handoff lockout.
      // Recover only this optional read; a broken physical query/connection or
      // a supplied revision on the write path still fails normally.
      await transaction.query("SAVEPOINT handoff_native_payment_read");
      try {
        // 흐름 8차 PR B: the same read gives the handoff summaries (unchanged) and the display-only receivable words.
        const facts = await readPaymentListFacts(
          transaction, storeId, [...new Set(result.rows.map((row) => row.intake_id))],
        );
        nativePayments = facts?.summaries ?? null;
        receivables = facts?.receivables ?? null;
      } catch (error) {
        await transaction.query("ROLLBACK TO SAVEPOINT handoff_native_payment_read");
        console.error("handoff payment reference unavailable", safeErrorMetadata(error));
      }
      await transaction.query("RELEASE SAVEPOINT handoff_native_payment_read");
      const lockerRows = await readLockerHandoffRows(transaction, storeId, result.rows.map(row => row.item_id));
      return { rows: result.rows, nativePayments, receivables, lockerRows, listCapabilities, tagColorColumn };
    });

    const visibleRows = input.query?.trim() || input.customerId ? rows
      : rows.filter(row => lockerRows.get(row.item_id)?.status !== "DISPLAYED");
    return visibleRows.map((row): HandoffItem => {
      const priceFacts = readItemListPriceFacts(row);
      // D③-2: a row without its one active tag shows no number, so it shows no tag color either.
      const tagColor = row.tag_label === null ? undefined : displayTagColor(
        listCapabilities.physicalTags ? row.physical_tag_color : undefined, tagColorColumn ? row.tag_color_code : undefined);
      return {
        itemId: row.item_id,
        intakeId: row.intake_id,
        intakeNo: row.intake_no,
        customerId: row.customer_id,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        // display only (the color dot); an unknown stored value reads as none.
        customerColor: customerColorFromColumn(row.customer_color),
        tagAssignmentId: row.tag_assignment_id,
        tagLabel: row.tag_label,
        ...(tagColor !== undefined ? { tagColor } : {}),
        itemName: row.item_name,
        treatment: row.treatment,
        completedAt: row.completed_at === null ? null : new Date(row.completed_at).toISOString(),
        autoCompleteOnHandoff: autoCompletesOnHandoff(row.item_work_state),
        expectedDeliveryDate: row.expected_delivery_date,
        itemUpdatedAt: new Date(row.item_updated_at).toISOString(),
        itemWorkState: row.item_work_state,
        itemHoldState: row.item_hold_state,
        intakeVersion: Number(row.intake_version),
        intakeHoldState: row.intake_hold_state,
        paymentState: row.payment_state,
        nativePayment: nativePayments?.get(row.intake_id) ?? null,
        storageLocation: row.storage_location_id === null ? null : {
          id: row.storage_location_id,
          code: row.storage_location_code as string,
          label: row.storage_location_label as string,
        },
        storageRevision: Number(row.storage_revision),
        intakeHandoffMethod: row.intake_handoff_method,
        itemHandoffMethodOverride: row.item_handoff_method_override,
        effectiveHandoffMethod: row.effective_handoff_method,
        custodyState: row.custody_state,
        ...(lockerRows.has(row.item_id) ? { lockerHandoff: lockerRows.get(row.item_id) } : {}),
        ...(row.locker_collection ? { lockerCollection: true as const } : {}),
        handedOffAt: toDateTime(row.handed_off_at),
        handoffRevision: Number(row.handoff_revision),
        orderHubLinked: row.orderhub_linked,
        ...(row.store_delivery_source && row.effective_handoff_method === "ORDERHUB_DELIVERY" ? {
          storeDeliveryEligible: true as const,
          ...(row.orderhub_delivery_exported ? { orderHubDeliveryExported: true as const }
            : row.intake_handoff_method === "ORDERHUB_DELIVERY" ? { orderHubDeliveryExportable: true as const } : {}),
        } : {}),
        handoffBlockedReasons: blockers(row),
        intakeCreatedAt: new Date(row.intake_created_at).toISOString(),
        ...readItemListWorkDetails(row),
        ...(priceFacts ? { priceFacts } : {}),
        // Same ledger read and snapshot as nativePayment above; a failed or not-ready read is UNAVAILABLE.
        intakePayment: toListIntakePayment(nativePayments, row.intake_id, receivables),
      };
    });
  }

  async applyAction(
    storeId: string,
    input: HandoffActionInput,
    idempotencyKey: string,
  ): Promise<{ result: HandoffActionResult; replayed: boolean }> {
    return this.applyActionWith(storeId, input, idempotencyKey, {});
  }

  /**
   * G3: OrderHub delivered this linked intake, so its items still in store custody are
   * handed to the customer without staff confirmation. Same guarded path as a staff handoff (stale checks, tag, storage,
   * append-only ledgers); the custody target is CUSTOMER with concrete store-pickup intent, exactly like 매장 배달, so
   * the current DB guard accepts it. `onRecorded` runs inside the same transaction.
   */
  async recordOrderHubDeliveryCompletion(
    storeId: string,
    completion: { orderId: string; intakeId: string; sequence: number; deliveredAt: string },
    onRecorded: (transaction: QueryExecutor, result: HandoffActionResult) => Promise<void>,
  ): Promise<{ status: "RECORDED"; result: HandoffActionResult; replayed: boolean }
    | { status: "ALREADY_HANDED_OFF" } | { status: "NOT_READY"; reason: string }> {
    const intake = await this.database.query<{ customer_id: string; active_count: number | string; store_count: number | string }>(
      `SELECT intake.customer_id,
              (SELECT COUNT(*) FROM laundry_items item WHERE item.store_id = intake.store_id AND item.intake_id = intake.id
                 AND item.cancelled_at IS NULL)::integer AS active_count,
              (SELECT COUNT(*) FROM laundry_items item WHERE item.store_id = intake.store_id AND item.intake_id = intake.id
                 AND item.cancelled_at IS NULL AND item.custody_state = 'STORE' AND item.handed_off_at IS NULL)::integer AS store_count
         FROM laundry_intakes intake WHERE intake.store_id = $1 AND intake.id = $2`,
      [storeId, completion.intakeId],
    );
    const row = intake.rows[0];
    if (!row) return { status: "NOT_READY", reason: "INTAKE_NOT_FOUND" };
    if (Number(row.active_count) > 0 && Number(row.store_count) === 0) return { status: "ALREADY_HANDED_OFF" };
    const candidates = (await this.search(storeId, { customerId: row.customer_id }))
      .filter((item) => item.intakeId === completion.intakeId);
    // Every item still in the store must be a ready, unblocked delivery item; otherwise staff reconcile it.
    if (candidates.length === 0 || candidates.length !== Number(row.store_count)) return { status: "NOT_READY", reason: "ITEMS_NOT_READY" };
    const blocked = candidates.find((item) => item.handoffBlockedReasons.length > 0 || item.lockerHandoff);
    if (blocked) return { status: "NOT_READY", reason: blocked.lockerHandoff ? "ITEM_IN_LOCKER" : `BLOCKED_${blocked.handoffBlockedReasons[0]}` };
    const input: HandoffActionInput = {
      action: "CUSTOMER_HANDOFF",
      items: candidates.map((item) => ({
        itemId: item.itemId,
        expectedItemUpdatedAt: item.itemUpdatedAt,
        expectedItemWorkState: item.itemWorkState,
        expectedItemHoldState: item.itemHoldState,
        expectedIntakeVersion: item.intakeVersion,
        expectedIntakeHoldState: item.intakeHoldState,
        expectedPaymentState: item.paymentState,
        expectedTagAssignmentId: item.tagAssignmentId,
        expectedStorageLocationId: item.storageLocation?.id ?? null,
        expectedStorageRevision: item.storageRevision,
        expectedOutboundHandoffMethod: item.effectiveHandoffMethod,
        expectedCustodyState: item.custodyState,
        expectedHandedOffAt: item.handedOffAt,
        expectedHandoffRevision: item.handoffRevision,
        expectedOrderHubLinked: item.orderHubLinked,
      })),
    };
    const recorded = await this.applyActionWith(storeId, input,
      `orderhub-delivery-completion:${completion.orderId}:${completion.intakeId}`, { orderHubDelivery: completion, onRecorded });
    return { status: "RECORDED", ...recorded };
  }

  private async applyActionWith(
    storeId: string,
    input: HandoffActionInput,
    idempotencyKey: string,
    options: {
      orderHubDelivery?: { orderId: string; intakeId: string; sequence: number; deliveredAt: string };
      onRecorded?: (transaction: QueryExecutor, result: HandoffActionResult) => Promise<void>;
    },
  ): Promise<{ result: HandoffActionResult; replayed: boolean }> {
    const canonicalInput = canonicalize(handoffActionInputSchema.parse(input));
    if (canonicalInput.action === "ORDERHUB_DRIVER_HANDOFF") {
      // The intermediate "with the OrderHub driver" custody stays closed until the DB guard allows ORDERHUB_DRIVER
      // (separate schema PR). Delivery itself works: 'OrderHub 배달로 보내기' + automatic handoff on delivery (G2/G3).
      throw new IntakeServiceError(
        "ORDERHUB_DRIVER_HANDOFF_NOT_ACTIVATED",
        "기사 인계 기록은 아직 열리지 않았습니다. 'OrderHub 배달로 보내기'를 쓰면 배송 완료 때 자동으로 출고됩니다.",
        409,
      );
    }
    const orderHubDelivery = options.orderHubDelivery;
    if (orderHubDelivery && (canonicalInput.action !== "CUSTOMER_HANDOFF" || canonicalInput.customerHandoffMode)) {
      throw new IntakeServiceError("HANDOFF_METHOD_MISMATCH", "OrderHub 배송 완료는 고객 인도로만 기록합니다.", 409);
    }
    const hash = requestHash(orderHubDelivery ? { ...canonicalInput, orderHubDelivery } : canonicalInput);
    const itemIds = canonicalInput.items.map((item) => item.itemId);
    const selectedById = new Map(canonicalInput.items.map((item) => [item.itemId, item]));
    const isStoreDelivery = canonicalInput.customerHandoffMode === "STORE_DELIVERY";
    // The native custody projection still represents a completed CUSTOMER_HANDOFF.
    // Record how the customer received the garment in the append-only audit event.
    const concreteMethod = "STORE_PICKUP" as const;
    const targetCustody = "CUSTOMER" as const;
    // e2-0016 (세탁물 시트): the method the garment actually left by. OrderHub's delivery
    // completion is ORDERHUB_DELIVERY even though the custody projection keeps its store-pickup intent (above); a staff
    // handoff, 매장 배달 included, is STORE_PICKUP like the projection. Only written where the column exists.
    const actualHandoffMethod = orderHubDelivery ? "ORDERHUB_DELIVERY" as const : concreteMethod;

    return this.database.transaction(async (transaction) => {
      const storeLock = await transaction.query<{ id: string }>(
        "SELECT id FROM stores WHERE id = $1 FOR UPDATE",
        [storeId],
      );
      const writesActualHandoff = await laundryItemSheetColumnsReady(transaction);
      if (!storeLock.rows[0]) {
        throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
      }

      const reservation = await reserveAction(transaction, storeId, idempotencyKey, hash);
      if (reservation.replayed) return { result: reservation.result, replayed: true };

      await assertItemsOutsideLocker(transaction, storeId, itemIds);
      const lockedResult = await transaction.query<LockedItemRow>(
        `SELECT
           item.id AS item_id,
           intake.id AS intake_id,
           intake.intake_no,
           intake.customer_id,
           intake.intake_state,
           intake.cancelled_at AS intake_cancelled_at,
           intake.version AS intake_version,
           intake.hold_state AS intake_hold_state,
           intake.payment_state AS intake_payment_state,
           intake.shipped_at AS intake_shipped_at,
           intake.outbound_handoff_method AS intake_handoff_method,
           intake.work_state AS intake_work_state,
           intake.completed_at AS intake_completed_at,
           item.work_state AS item_work_state,
           item.hold_state AS item_hold_state,
           item.completed_at AS item_completed_at,
           item.cancelled_at AS item_cancelled_at,
           item.shipped_at AS item_shipped_at,
           item.updated_at AS item_updated_at,
           to_char(item.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS item_updated_at_exact,
           item.storage_location_id,
           item.stored_at,
           item.storage_revision,
           item.handoff_method_override AS item_handoff_method_override,
           COALESCE(item.handoff_method_override, intake.outbound_handoff_method) AS effective_handoff_method,
           item.custody_state,
           item.handed_off_at,
           item.handoff_revision,
           false AS orderhub_linked,
           ${STORE_DELIVERY_SOURCE_SQL} AS store_delivery_source,
           intake.source AS intake_source,
           intake.source_order_id
         FROM laundry_items item
         JOIN laundry_intakes intake
           ON intake.id = item.intake_id AND intake.store_id = item.store_id
         JOIN customers customer
           ON customer.id = intake.customer_id AND customer.store_id = intake.store_id
         WHERE item.store_id = $1 AND item.id = ANY($2::uuid[])
         ORDER BY item.id
         FOR UPDATE OF item, intake`,
        [storeId, itemIds],
      );
      const locked = lockedResult.rows;
      if (locked.length !== itemIds.length) {
        throw new IntakeServiceError(
          "HANDOFF_ITEMS_NOT_FOUND",
          "선택한 인도 품목을 찾을 수 없습니다.",
          404,
        );
      }

      // Native payments share the store lock, so a supplied review revision
      // cannot change between this check and physical handoff. Older released
      // clients omit the axis and retain their existing guards and replay body.
      const reviewedIntakeIds = [...new Set(locked.filter((item) => (
        selectedById.get(item.item_id)?.expectedPaymentLedgerRevision !== undefined
      )).map((item) => item.intake_id))];
      const reviewedPayments = reviewedIntakeIds.length === 0 ? null
        : await readPaymentHandoffSummaries(transaction, storeId, reviewedIntakeIds);

      const activeTags = await transaction.query<ActiveTagRow>(
        `SELECT
           laundry_item_id,
           id AS tag_assignment_id,
           tag_label
         FROM tag_assignments
         WHERE store_id = $1
           AND laundry_item_id = ANY($2::uuid[])
           AND released_at IS NULL
         ORDER BY laundry_item_id, id
         FOR UPDATE`,
        [storeId, itemIds],
      );
      const tagsByItem = new Map<string, ActiveTagRow[]>();
      for (const tag of activeTags.rows) {
        const current = tagsByItem.get(tag.laundry_item_id) ?? [];
        current.push(tag);
        tagsByItem.set(tag.laundry_item_id, current);
      }

      const locationIds = [...new Set(locked.flatMap((item) => (
        item.storage_location_id ? [item.storage_location_id] : []
      )))].sort();
      const lockedLocations = locationIds.length === 0
        ? { rows: [] as LockedLocationRow[] }
        : await transaction.query<LockedLocationRow>(
          `SELECT id, code, label
             FROM storage_locations
            WHERE store_id = $1 AND id = ANY($2::uuid[])
            ORDER BY id
            FOR UPDATE`,
          [storeId, locationIds],
        );
      const locationById = new Map(lockedLocations.rows.map((location) => [location.id, location]));

      const stale = locked.find((item) => {
        const selected = selectedById.get(item.item_id);
        const activeTag = tagsByItem.get(item.item_id) ?? [];
        if (!selected) return true;
        return new Date(item.item_updated_at).toISOString() !== selected.expectedItemUpdatedAt
          || item.item_work_state !== selected.expectedItemWorkState
          || item.item_hold_state !== selected.expectedItemHoldState
          || Number(item.intake_version) !== selected.expectedIntakeVersion
          || item.intake_hold_state !== selected.expectedIntakeHoldState
          || item.intake_payment_state !== selected.expectedPaymentState
          || (selected.expectedPaymentLedgerRevision !== undefined
            && selected.expectedPaymentLedgerRevision !== reviewedPayments?.get(item.intake_id)?.ledgerRevision)
          || (activeTag.length === 1 ? activeTag[0]?.tag_assignment_id ?? null : null)
            !== selected.expectedTagAssignmentId
          || item.storage_location_id !== selected.expectedStorageLocationId
          || Number(item.storage_revision) !== selected.expectedStorageRevision
          || item.effective_handoff_method !== selected.expectedOutboundHandoffMethod
          || item.custody_state !== selected.expectedCustodyState
          || toDateTime(item.handed_off_at) !== selected.expectedHandedOffAt
          || Number(item.handoff_revision) !== selected.expectedHandoffRevision
          || item.orderhub_linked !== selected.expectedOrderHubLinked;
      });
      if (stale) {
        throw new IntakeServiceError(
          "STALE_HANDOFF_SELECTION",
          "선택 후 품목·접수·결제·택·보관·인도 정보가 바뀌었습니다. 목록을 새로고침한 뒤 다시 선택해 주세요.",
          409,
          { itemId: stale.item_id },
        );
      }

      if (locked.some((item) => (
        item.intake_state !== "CONFIRMED" || item.intake_cancelled_at !== null
      ))) {
        throw new IntakeServiceError(
          "HANDOFF_INTAKE_NOT_CONFIRMED",
          "확정된 접수의 품목만 인도할 수 있습니다.",
          409,
        );
      }
      if (locked.some((item) => item.item_cancelled_at !== null)) {
        throw new IntakeServiceError(
          "HANDOFF_ITEM_CANCELLED",
          "취소된 품목은 인도할 수 없습니다.",
          409,
        );
      }
      // Counter#53: READY/IN_PROCESS items are completed by this customer handoff (HANDOFF_AUTO_COMPLETE).
      const autoSupported = await autoCompletionSupported(transaction);
      const isAuto = (item: LockedItemRow) => autoSupported
        && autoCompletesOnHandoff(item.item_work_state) && item.item_completed_at === null;
      if (locked.some((item) => !isAuto(item) && (
        item.item_work_state !== "COMPLETED" || item.item_completed_at === null
      ))) {
        throw new IntakeServiceError(
          "HANDOFF_ITEM_NOT_COMPLETED",
          "작업 대기·작업 중·완성 품목만 인도할 수 있습니다.",
          409,
        );
      }
      if (locked.some((item) => (
        item.intake_hold_state !== "NONE" || item.item_hold_state !== "NONE"
      ))) {
        throw new IntakeServiceError(
          "HANDOFF_ITEM_ON_HOLD",
          "보류 중인 완성품은 인도할 수 없습니다.",
          409,
        );
      }
      if (locked.some((item) => (tagsByItem.get(item.item_id) ?? []).length !== 1)) {
        throw new IntakeServiceError(
          "HANDOFF_TAG_MISSING",
          "현재 택번호가 하나로 확인되는 완성품만 인도할 수 있습니다.",
          409,
        );
      }
      if (locked.some((item) => !isAuto(item) && (
        item.storage_location_id === null
        || Number(item.storage_revision) <= 0
        || !locationById.has(item.storage_location_id)
      ))) {
        throw new IntakeServiceError(
          "HANDOFF_STORAGE_MISSING",
          "현재 보관 위치가 확인되는 완성품만 인도할 수 있습니다.",
          409,
        );
      }
      if (locked.some((item) => (
        item.custody_state !== "STORE"
        || item.handed_off_at !== null
        || item.item_shipped_at !== null
        || Number(item.handoff_revision) < 0
        || (isAuto(item) && Number(item.handoff_revision) !== 0)
      ))) {
        throw new IntakeServiceError(
          "HANDOFF_ALREADY_RECORDED",
          "이미 인도된 품목이 포함되어 있습니다. 목록을 새로고침해 주세요.",
          409,
        );
      }

      if (new Set(locked.map((item) => item.customer_id)).size !== 1) {
        throw new IntakeServiceError(
          "HANDOFF_CUSTOMER_BATCH_MISMATCH",
          "고객 인도는 같은 고객의 품목만 한 번에 처리할 수 있습니다.",
          409,
        );
      }
      if (isStoreDelivery && locked.some((item) => (
        item.effective_handoff_method !== "ORDERHUB_DELIVERY" || !item.store_delivery_source || item.orderhub_linked || isAuto(item)
      ))) {
        throw new IntakeServiceError(
          "HANDOFF_METHOD_MISMATCH",
          "매장이나 전화로 접수한 배달 완성품만 매장 배달로 인도할 수 있습니다.",
          409,
        );
      }
      if (orderHubDelivery) {
        if (locked.some((item) => item.effective_handoff_method !== "ORDERHUB_DELIVERY" || isAuto(item)
          || item.intake_id !== orderHubDelivery.intakeId)) {
          throw new IntakeServiceError(
            "HANDOFF_METHOD_MISMATCH",
            "OrderHub 배송으로 정한 해당 접수의 완성품만 배송 완료로 인도할 수 있습니다.",
            409,
          );
        }
        const linkedOrderId = await readOrderHubSyncOrderId(transaction, storeId, orderHubDelivery.intakeId, {
          source: locked[0]!.intake_source, source_order_id: locked[0]!.source_order_id,
        });
        if (linkedOrderId !== orderHubDelivery.orderId) {
          throw new IntakeServiceError("ORDERHUB_DELIVERY_LINK_MISMATCH", "OrderHub 주문과 연결된 접수가 아닙니다.", 409);
        }
      }
      if (!isStoreDelivery && !orderHubDelivery && locked.some((item) => item.effective_handoff_method === "ORDERHUB_DELIVERY")) {
        throw new IntakeServiceError(
          "HANDOFF_METHOD_MISMATCH",
          "OrderHub 배송으로 정한 품목은 고객에게 직접 인도할 수 없습니다.",
          409,
        );
      }
      const autoItems = locked.filter(isAuto);
      if (autoItems.some((item) => (
        Number(item.storage_revision) !== 0 || item.storage_location_id !== null || item.stored_at !== null
      ))) {
        throw new IntakeServiceError(
          "HANDOFF_AUTO_COMPLETE_STORAGE_CHANGED",
          "보관 이력이 있는 완성 전 품목은 출고 시 자동 완성할 수 없습니다. 목록을 새로고침해 주세요.",
          409,
        );
      }
      if (autoItems.length > 0) {
        const pending = await transaction.query<{ pending_count: number | string }>(
          `SELECT native_item_work_checklist_pending_count($1::uuid, item_id)::integer AS pending_count
             FROM unnest($2::uuid[]) AS item_id`,
          [storeId, autoItems.map((item) => item.item_id)],
        );
        if (pending.rows.some((row) => Number(row.pending_count) !== 0)) {
          throw new IntakeServiceError(
            "COMPLETION_PROCESS_WORK_PENDING",
            "추가 공정 체크가 남아 있어 출고 시 자동 완성할 수 없습니다.",
            409,
          );
        }
      }

      const affectedIntakeIds = [...new Set(locked.map((item) => item.intake_id))].sort();
      const custodyRows = await transaction.query<IntakeCustodyRow>(
        `SELECT id AS item_id, intake_id, work_state, completed_at, custody_state, handed_off_at
           FROM laundry_items
          WHERE store_id = $1
            AND intake_id = ANY($2::uuid[])
            AND cancelled_at IS NULL
          ORDER BY id
          FOR UPDATE`,
        [storeId, affectedIntakeIds],
      );
      const custodyByIntake = new Map<string, IntakeCustodyRow[]>();
      for (const row of custodyRows.rows) {
        const current = custodyByIntake.get(row.intake_id) ?? [];
        current.push(row);
        custodyByIntake.set(row.intake_id, current);
      }
      const aggregateConflict = locked.find((item) => {
        const activeItems = custodyByIntake.get(item.intake_id) ?? [];
        const handedOffItems = activeItems.filter((candidate) => (
          candidate.custody_state !== "STORE" && candidate.handed_off_at !== null
        ));
        const allHandedOff = activeItems.length > 0 && handedOffItems.length === activeItems.length;
        return (item.intake_shipped_at !== null) !== allHandedOff;
      });
      if (aggregateConflict) {
        throw new IntakeServiceError(
          "HANDOFF_INTAKE_AGGREGATE_CONFLICT",
          "접수 인도 요약과 품목별 물리적 인도 상태가 일치하지 않습니다. 정정 후 다시 시도해 주세요.",
          409,
          { intakeId: aggregateConflict.intake_id },
        );
      }

      const handedOffAt = new Date().toISOString();
      const itemResults: HandoffActionResult["items"] = [];
      const autoCompletedItemIds: string[] = [];
      const releasedLocationIds = new Set<string>();
      for (const item of locked) {
        const activeTag = (tagsByItem.get(item.item_id) as [ActiveTagRow])[0];
        if (isAuto(item)) {
          // Counter#53 / 051: completion fact, then the auto-completion handoff proof, then the
          // item projection, all in this transaction. The DB triggers re-check every field.
          const operationKey = scopedEventKey("handoff", idempotencyKey, item.item_id);
          const completionEventId = randomUUID();
          await transaction.query(
            `INSERT INTO status_events (
               id, store_id, intake_id, laundry_item_id, event_type, idempotency_key,
               before_state, after_state, reason, actor_role, occurred_at
             ) VALUES (
               $1, $2, $3, $4, 'ITEM_COMPLETED', $5,
               $6::jsonb, $7::jsonb, '출고 시 자동 완성', 'LOCAL_API', $8::timestamptz
             )`,
            [
              completionEventId, storeId, item.intake_id, item.item_id,
              `${HANDOFF_ACTION_SCOPE}:${idempotencyKey}:complete:${item.item_id}`,
              JSON.stringify({ workState: item.item_work_state }),
              JSON.stringify({ source: "HANDOFF_AUTO_COMPLETE", workState: "COMPLETED", completedAt: handedOffAt }),
              handedOffAt,
            ],
          );
          const autoRequest = {
            source: "WEB_CUSTOMER_HANDOFF", operationKey, itemId: item.item_id, intakeId: item.intake_id,
            customerId: item.customer_id, deviceRecordedAt: handedOffAt,
            expected: {
              itemUpdatedAt: item.item_updated_at_exact, intakeVersion: String(item.intake_version),
              workState: item.item_work_state, tagAssignmentId: activeTag.tag_assignment_id,
              storageRevision: "0", handoffRevision: "0",
            },
          };
          const autoResult = {
            source: "HANDOFF_AUTO_COMPLETE", itemId: item.item_id, intakeId: item.intake_id,
            completedAt: handedOffAt, handedOffAt, handoffRevision: "1", storageRevision: "1",
          };
          await transaction.query(
            `INSERT INTO item_handoff_events (
               id, store_id, intake_id, laundry_item_id, action,
               outbound_handoff_method, from_custody_state, to_custody_state,
               before_handoff_revision, handoff_revision, item_updated_at_before,
               intake_version_before, payment_state_snapshot, tag_assignment_id,
               storage_revision_before, idempotency_key, actor_role, occurred_at,
               completion_source, completion_status_event_id, auto_complete_transaction_id,
               auto_complete_request_sha256, auto_complete_request, auto_complete_result
             ) VALUES (
               $1, $2, $3, $4, 'CUSTOMER_HANDOFF',
               'STORE_PICKUP', 'STORE', 'CUSTOMER',
               0, 1, $5::timestamptz,
               $6, $7::laundry_payment_state, $8,
               0, $9, 'LOCAL_API', $10::timestamptz,
               'HANDOFF_AUTO_COMPLETE', $11, txid_current(),
               $12, $13::jsonb, $14::jsonb
             )`,
            [
              randomUUID(), storeId, item.intake_id, item.item_id, item.item_updated_at_exact,
              Number(item.intake_version), item.intake_payment_state, activeTag.tag_assignment_id,
              operationKey, handedOffAt, completionEventId,
              requestHash(autoRequest), JSON.stringify(autoRequest), JSON.stringify(autoResult),
            ],
          );
          const completed = await transaction.query<{ handoff_revision: number | string; storage_revision: number | string }>(
            `UPDATE laundry_items
                SET work_state = 'COMPLETED',
                    completed_at = $3::timestamptz,
                    handoff_method_override = 'STORE_PICKUP',
                    custody_state = 'CUSTOMER',
                    handed_off_at = $3::timestamptz,
                    shipped_at = $3::timestamptz,
                    handoff_revision = 1,
                    storage_revision = 1,${writesActualHandoff ? "\n                    actual_handoff_method = $6::outbound_handoff_method," : ""}
                    updated_at = greatest(updated_at, $3::timestamptz)
              WHERE store_id = $1 AND id = $2
                AND updated_at = $4::timestamptz AND work_state = $5::laundry_work_state
                AND handoff_revision = 0 AND storage_revision = 0
              RETURNING handoff_revision, storage_revision`,
            [storeId, item.item_id, handedOffAt, item.item_updated_at_exact, item.item_work_state,
              ...(writesActualHandoff ? [actualHandoffMethod] : [])],
          );
          if (completed.rows.length !== 1 || Number(completed.rows[0].handoff_revision) !== 1
            || Number(completed.rows[0].storage_revision) !== 1) {
            throw new IntakeServiceError(
              "STALE_HANDOFF_SELECTION",
              "출고 시 자동 완성 중 품목 상태가 변경되었습니다. 목록을 새로고침한 뒤 다시 선택해 주세요.",
              409,
              { itemId: item.item_id },
            );
          }
          await transaction.query(
            `INSERT INTO status_events (
               id, store_id, intake_id, laundry_item_id, event_type, idempotency_key,
               before_state, after_state, reason, actor_role, occurred_at
             ) VALUES (
               $1, $2, $3, $4, 'ITEM_HANDOFF_RECORDED', $5,
               $6::jsonb, $7::jsonb, '고객에게 인도(출고 시 자동 완성)', 'LOCAL_API', $8::timestamptz
             )`,
            [
              randomUUID(), storeId, item.intake_id, item.item_id,
              `${HANDOFF_ACTION_SCOPE}:${idempotencyKey}:item:${item.item_id}`,
              JSON.stringify({
                custodyState: item.custody_state, handedOffAt: null, handoffRevision: 0,
                effectiveHandoffMethod: item.effective_handoff_method, storageLocationId: null, storageRevision: 0,
                workState: item.item_work_state,
              }),
              JSON.stringify({
                custodyState: targetCustody, handedOffAt, handoffRevision: 1,
                effectiveHandoffMethod: concreteMethod, storageLocationId: null, storageRevision: 1,
                workState: "COMPLETED", completionSource: "HANDOFF_AUTO_COMPLETE",
              }),
              handedOffAt,
            ],
          );
          itemResults.push({ itemId: item.item_id, custodyState: targetCustody, handoffRevision: 1 });
          autoCompletedItemIds.push(item.item_id);
          continue;
        }
        const location = locationById.get(item.storage_location_id as string) as LockedLocationRow;
        const beforeStorageRevision = Number(item.storage_revision);
        const beforeHandoffRevision = Number(item.handoff_revision);
        const updated = await transaction.query<{
          handoff_revision: number | string;
          storage_revision: number | string;
        }>(
          `UPDATE laundry_items
              SET handoff_method_override = $3::outbound_handoff_method,
                  custody_state = $4::physical_custody_state,
                  handed_off_at = $5::timestamptz,
                  shipped_at = $5::timestamptz,
                  handoff_revision = handoff_revision + 1,
                  storage_location_id = NULL,
                  stored_at = NULL,
                  storage_revision = storage_revision + 1,${writesActualHandoff ? "\n                  actual_handoff_method = $8::outbound_handoff_method," : ""}
                  updated_at = $5::timestamptz
            WHERE store_id = $1
              AND id = $2
              AND handoff_revision = $6
              AND storage_revision = $7
            RETURNING handoff_revision, storage_revision`,
          [
            storeId,
            item.item_id,
            concreteMethod,
            targetCustody,
            handedOffAt,
            beforeHandoffRevision,
            beforeStorageRevision,
            ...(writesActualHandoff ? [actualHandoffMethod] : []),
          ],
        );
        const nextHandoffRevision = Number(updated.rows[0]?.handoff_revision ?? -1);
        const nextStorageRevision = Number(updated.rows[0]?.storage_revision ?? -1);
        if (nextHandoffRevision !== beforeHandoffRevision + 1
          || nextStorageRevision !== beforeStorageRevision + 1) {
          throw new IntakeServiceError(
            "STALE_HANDOFF_SELECTION",
            "인도 처리 중 품목 상태가 변경되었습니다. 목록을 새로고침한 뒤 다시 선택해 주세요.",
            409,
            { itemId: item.item_id },
          );
        }

        await transaction.query(
          `INSERT INTO item_storage_events (
             id, store_id, laundry_item_id, event_type,
             from_location_id, from_location_code, from_location_label,
             storage_revision, idempotency_key, actor_role, reason, occurred_at
           ) VALUES (
             $1, $2, $3, 'REMOVED',
             $4, $5, $6,
             $7, $8, 'LOCAL_API', 'HANDOFF', $9::timestamptz
           )`,
          [
            randomUUID(),
            storeId,
            item.item_id,
            location.id,
            location.code,
            location.label,
            nextStorageRevision,
            scopedEventKey("storage", idempotencyKey, item.item_id),
            handedOffAt,
          ],
        );
        await transaction.query(
          `INSERT INTO item_handoff_events (
             id, store_id, intake_id, laundry_item_id, action,
             outbound_handoff_method, from_custody_state, to_custody_state,
             before_handoff_revision, handoff_revision, item_updated_at_before,
             intake_version_before, payment_state_snapshot, tag_assignment_id,
             storage_location_id, storage_location_code, storage_location_label,
             storage_revision_before, idempotency_key, actor_role, occurred_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6::outbound_handoff_method, 'STORE', $7::physical_custody_state,
             $8, $9, $10::timestamptz,
             $11, $12::laundry_payment_state, $13,
             $14, $15, $16,
             $17, $18, 'LOCAL_API', $19::timestamptz
           )`,
          [
            randomUUID(),
            storeId,
            item.intake_id,
            item.item_id,
            canonicalInput.action,
            concreteMethod,
            targetCustody,
            beforeHandoffRevision,
            nextHandoffRevision,
            toDateTime(item.item_updated_at),
            Number(item.intake_version),
            item.intake_payment_state,
            activeTag.tag_assignment_id,
            location.id,
            location.code,
            location.label,
            beforeStorageRevision,
            scopedEventKey("handoff", idempotencyKey, item.item_id),
            handedOffAt,
          ],
        );
        const nativePaymentSnapshot = selectedById.get(item.item_id)?.expectedPaymentLedgerRevision === undefined
          ? undefined : reviewedPayments?.get(item.intake_id);
        await transaction.query(
          `INSERT INTO status_events (
             id, store_id, intake_id, laundry_item_id, event_type, idempotency_key,
             before_state, after_state, reason, actor_role, occurred_at
           ) VALUES (
             $1, $2, $3, $4, 'ITEM_HANDOFF_RECORDED', $5,
             $6::jsonb, $7::jsonb, $8, 'LOCAL_API', $9::timestamptz
           )`,
          [
            randomUUID(),
            storeId,
            item.intake_id,
            item.item_id,
            `${HANDOFF_ACTION_SCOPE}:${idempotencyKey}:item:${item.item_id}`,
            JSON.stringify({
              custodyState: item.custody_state,
              handedOffAt: toDateTime(item.handed_off_at),
              handoffRevision: beforeHandoffRevision,
              effectiveHandoffMethod: item.effective_handoff_method,
              storageLocationId: location.id,
              storageRevision: beforeStorageRevision,
              nativePayment: nativePaymentSnapshot,
            }),
            JSON.stringify({
              custodyState: targetCustody,
              handedOffAt,
              handoffRevision: nextHandoffRevision,
              effectiveHandoffMethod: concreteMethod,
              storageLocationId: null,
              storageRevision: nextStorageRevision,
              nativePayment: nativePaymentSnapshot,
              customerHandoffMode: orderHubDelivery ? "ORDERHUB_DELIVERY" : canonicalInput.customerHandoffMode,
              ...(orderHubDelivery ? { orderHubDelivery } : {}),
            }),
            orderHubDelivery ? "OrderHub 배송 완료로 고객 인도" : isStoreDelivery ? "매장 배달로 고객 인도" : "고객에게 완성품 인도",
            handedOffAt,
          ],
        );
        releasedLocationIds.add(location.id);
        itemResults.push({
          itemId: item.item_id,
          custodyState: targetCustody,
          handoffRevision: nextHandoffRevision,
        });
      }

      if (releasedLocationIds.size > 0) {
        await transaction.query(
          `UPDATE storage_locations
              SET version = version + 1,
                  updated_at = $3::timestamptz
            WHERE store_id = $1 AND id = ANY($2::uuid[])`,
          [storeId, [...releasedLocationIds].sort(), handedOffAt],
        );
      }

      const intakeBefore = new Map<string, LockedItemRow>();
      for (const item of locked) intakeBefore.set(item.intake_id, item);
      const autoIntakeIds = new Set(autoItems.map((item) => item.intake_id));
      const intakeResults: HandoffIntakeResult[] = [];
      for (const [intakeId, before] of [...intakeBefore.entries()].sort((left, right) => (
        left[1].intake_no.localeCompare(right[1].intake_no) || left[0].localeCompare(right[0])
      ))) {
        const aggregateResult = await transaction.query<AggregateRow & { completed_item_count: number | string }>(
          `SELECT
             COUNT(*)::integer AS active_item_count,
             COUNT(*) FILTER (
               WHERE custody_state <> 'STORE' AND handed_off_at IS NOT NULL
             )::integer AS handed_off_item_count,
             COUNT(*) FILTER (WHERE work_state = 'COMPLETED')::integer AS completed_item_count
           FROM laundry_items
           WHERE store_id = $1 AND intake_id = $2 AND cancelled_at IS NULL`,
          [storeId, intakeId],
        );
        const activeItemCount = Number(aggregateResult.rows[0]?.active_item_count ?? 0);
        const handedOffItemCount = Number(aggregateResult.rows[0]?.handed_off_item_count ?? 0);
        const allHandedOff = activeItemCount > 0 && handedOffItemCount === activeItemCount;
        const intakeHandedOffAt = allHandedOff ? handedOffAt : null;

        if (autoIntakeIds.has(intakeId)) {
          // Same intake roll-up as completion-service; one version bump covers completion and handoff.
          const completedItemCount = Number(aggregateResult.rows[0]?.completed_item_count ?? 0);
          const allCompleted = activeItemCount > 0 && completedItemCount === activeItemCount;
          const workState = allCompleted ? "COMPLETED" as const : "IN_PROCESS" as const;
          const intakeCompletedAt = allCompleted ? handedOffAt : null;
          if (!isTransitionAllowed("work", before.intake_work_state, workState)) {
            throw new IntakeServiceError(
              "COMPLETION_INTAKE_STATE_INVALID",
              "현재 접수 작업 상태에서는 출고 시 자동 완성할 수 없습니다.",
              409,
            );
          }
          await transaction.query(
            `UPDATE laundry_intakes
                SET work_state = $3,
                    completed_at = $4::timestamptz,
                    shipped_at = $5::timestamptz,
                    version = version + 1,
                    updated_at = $6::timestamptz
              WHERE store_id = $1 AND id = $2`,
            [storeId, intakeId, workState, intakeCompletedAt, intakeHandedOffAt, handedOffAt],
          );
          await transaction.query(
            `INSERT INTO status_events (
               id, store_id, intake_id, event_type, idempotency_key,
               before_state, after_state, actor_role, occurred_at
             ) VALUES (
               $1, $2, $3, 'INTAKE_WORK_STATE_UPDATED', $4,
               $5::jsonb, $6::jsonb, 'LOCAL_API', $7::timestamptz
             )`,
            [
              randomUUID(), storeId, intakeId, `${HANDOFF_ACTION_SCOPE}:${idempotencyKey}:work:${intakeId}`,
              JSON.stringify({ workState: before.intake_work_state, completedAt: toDateTime(before.intake_completed_at) }),
              JSON.stringify({ workState, completedAt: intakeCompletedAt, activeItemCount, completedItemCount,
                source: "HANDOFF_AUTO_COMPLETE" }),
              handedOffAt,
            ],
          );
        } else {
          await transaction.query(
            `UPDATE laundry_intakes
                SET shipped_at = $3::timestamptz,
                    version = version + 1,
                    updated_at = $4::timestamptz
              WHERE store_id = $1 AND id = $2`,
            [storeId, intakeId, intakeHandedOffAt, handedOffAt],
          );
        }
        await transaction.query(
          `INSERT INTO status_events (
             id, store_id, intake_id, event_type, idempotency_key,
             before_state, after_state, actor_role, occurred_at
           ) VALUES (
             $1, $2, $3, 'INTAKE_HANDOFF_UPDATED', $4,
             $5::jsonb, $6::jsonb, 'LOCAL_API', $7::timestamptz
           )`,
          [
            randomUUID(),
            storeId,
            intakeId,
            `${HANDOFF_ACTION_SCOPE}:${idempotencyKey}:intake:${intakeId}`,
            JSON.stringify({
              handedOffAt: toDateTime(before.intake_shipped_at),
              version: Number(before.intake_version),
            }),
            JSON.stringify({
              handedOffAt: intakeHandedOffAt,
              handedOffItemCount,
              activeItemCount,
              allHandedOff,
              version: Number(before.intake_version) + 1,
            }),
            handedOffAt,
          ],
        );

        // G1 출고: the handoff of an OrderHub-linked intake moves its OrderHub order.
        const syncOrderId = await this.readHandoffSyncOrderId(transaction, storeId, intakeId, {
          source: before.intake_source, source_order_id: before.source_order_id,
        });
        if (syncOrderId) {
          await queueOrderHubIntakeEvent(transaction, storeId, intakeId,
            createOrderHubOutboxEventKey(HANDOFF_ACTION_SCOPE, idempotencyKey, intakeId), "LAUNDRY_SHIPPING_CHANGED", {
              eventScope: "LAUNDRY_INTAKE",
              intakeId,
              sourceOrderId: syncOrderId,
              shippedAt: intakeHandedOffAt,
              shippedItemCount: handedOffItemCount,
              completedItemCount: Number(aggregateResult.rows[0]?.completed_item_count ?? 0),
              activeItemCount,
              allShipped: allHandedOff,
              occurredAt: handedOffAt,
            });
        }

        intakeResults.push({
          intakeId,
          intakeNo: before.intake_no,
          handedOffItemCount,
          activeItemCount,
          allHandedOff,
          handedOffAt: intakeHandedOffAt,
        });
      }

      const result: HandoffActionResult = {
        action: canonicalInput.action,
        ...(isStoreDelivery ? { customerHandoffMode: "STORE_DELIVERY" } : {}),
        handedOffItemIds: itemIds,
        handedOffAt,
        items: itemResults,
        intakes: intakeResults,
        ...(autoCompletedItemIds.length > 0 ? { autoCompletedItemIds } : {}),
        ...(orderHubDelivery ? { orderHubDelivery: { orderId: orderHubDelivery.orderId, sequence: orderHubDelivery.sequence } } : {}),
      };
      await options.onRecorded?.(transaction, result);
      await transaction.query(
        `UPDATE api_idempotency_keys
            SET response_body = $4::jsonb
          WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
        [storeId, HANDOFF_ACTION_SCOPE, idempotencyKey, JSON.stringify(result)],
      );
      return { result, replayed: false };
    });
  }

  async correctCustomerHandoff(
    storeId: string,
    input: HandoffCorrectionInput,
    idempotencyKey: string,
  ): Promise<{ result: HandoffCorrectionResult; replayed: boolean }> {
    const canonicalInput = canonicalizeCorrection(handoffCorrectionInputSchema.parse(input));
    const hash = requestHash(canonicalInput);
    const selected = canonicalInput.item;

    return this.database.transaction(async (transaction) => {
      const storeLock = await transaction.query<{ id: string }>(
        "SELECT id FROM stores WHERE id = $1 FOR UPDATE",
        [storeId],
      );
      if (!storeLock.rows[0]) {
        throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
      }

      const reservation = await reserveCorrection(
        transaction,
        storeId,
        idempotencyKey,
        hash,
        selected.itemId,
      );
      if (reservation.replayed) return { result: reservation.result, replayed: true };

      const lockedResult = await transaction.query<LockedCorrectionRow>(
        `SELECT
           item.id AS item_id,
           intake.id AS intake_id,
           intake.intake_no,
           intake.intake_state,
           intake.cancelled_at AS intake_cancelled_at,
           intake.version AS intake_version,
           intake.payment_state AS intake_payment_state,
           intake.shipped_at AS intake_shipped_at,
           item.work_state AS item_work_state,
           item.completed_at AS item_completed_at,
           item.cancelled_at AS item_cancelled_at,
           item.updated_at AS item_updated_at,
           intake.outbound_handoff_method AS intake_handoff_method,
           item.handoff_method_override AS item_handoff_method_override,
           COALESCE(item.handoff_method_override, intake.outbound_handoff_method)
             AS effective_handoff_method,
           item.custody_state,
           item.handed_off_at,
           item.handoff_revision,
           item.shipped_at AS item_shipped_at,
           item.storage_location_id,
           item.stored_at,
           item.storage_revision
         FROM laundry_items item
         JOIN laundry_intakes intake
           ON intake.id = item.intake_id AND intake.store_id = item.store_id
         WHERE item.store_id = $1 AND item.id = $2
         FOR UPDATE OF item, intake`,
        [storeId, selected.itemId],
      );
      const locked = lockedResult.rows[0];
      if (!locked) {
        throw new IntakeServiceError(
          "HANDOFF_CORRECTION_ITEM_NOT_FOUND",
          "정정할 고객 인도 품목을 찾을 수 없습니다.",
          404,
        );
      }

      if (new Date(locked.item_updated_at).toISOString() !== selected.expectedItemUpdatedAt
        || locked.custody_state !== selected.expectedCustodyState
        || toDateTime(locked.handed_off_at) !== selected.expectedHandedOffAt
        || Number(locked.handoff_revision) !== selected.expectedHandoffRevision
        || Number(locked.intake_version) !== selected.expectedIntakeVersion) {
        throw new IntakeServiceError(
          "STALE_HANDOFF_CORRECTION",
          "확인 후 품목 또는 접수 인도 상태가 바뀌었습니다. 상세를 새로 열어 다시 확인해 주세요.",
          409,
          { itemId: selected.itemId },
        );
      }

      if (locked.intake_state !== "CONFIRMED"
        || locked.intake_cancelled_at !== null
        || locked.item_cancelled_at !== null
        || locked.item_work_state !== "COMPLETED"
        || locked.item_completed_at === null) {
        throw new IntakeServiceError(
          "HANDOFF_CORRECTION_NOT_ALLOWED",
          "활성 상태의 완성 품목만 고객 인도 오선택을 정정할 수 있습니다.",
          409,
        );
      }
      if (locked.custody_state !== "CUSTOMER"
        || locked.handed_off_at === null
        || locked.item_shipped_at === null
        || toDateTime(locked.item_shipped_at) !== toDateTime(locked.handed_off_at)
        || Number(locked.handoff_revision) < 1
        || locked.storage_location_id !== null
        || locked.stored_at !== null
        || Number(locked.storage_revision) < 1
        || locked.item_handoff_method_override !== "STORE_PICKUP"
        || locked.effective_handoff_method !== "STORE_PICKUP") {
        throw new IntakeServiceError(
          "HANDOFF_CORRECTION_STATE_INVALID",
          "고객 인도 기록이 정정 가능한 상태와 일치하지 않습니다. 이력을 먼저 확인해 주세요.",
          409,
        );
      }

      const previousEvent = await transaction.query<PreviousCustomerHandoffRow>(
        `SELECT tag_assignment_id, action, handoff_revision, occurred_at::text AS occurred_at_exact
           FROM item_handoff_events
          WHERE store_id = $1
            AND laundry_item_id = $2
            AND handoff_revision = $3
          ORDER BY id
          FOR UPDATE`,
        [storeId, selected.itemId, Number(locked.handoff_revision)],
      );
      const previous = previousEvent.rows[0];
      if (previousEvent.rows.length !== 1
        || !previous
        || previous.action !== "CUSTOMER_HANDOFF"
        || Number(previous.handoff_revision) !== Number(locked.handoff_revision)) {
        throw new IntakeServiceError(
          "HANDOFF_CORRECTION_LEDGER_MISSING",
          "정정의 기준이 되는 고객 인도 원기록을 찾을 수 없습니다.",
          409,
        );
      }

      const previousMethodEvent = await transaction.query<{ before_state: unknown }>(
        `SELECT before_state
           FROM status_events
          WHERE store_id = $1
            AND intake_id = $2
            AND laundry_item_id = $3
            AND event_type = 'ITEM_HANDOFF_RECORDED'
            AND occurred_at = $4::timestamptz
            AND after_state->>'custodyState' = 'CUSTOMER'
            AND after_state->>'handoffRevision' = $5
          ORDER BY id`,
        [
          storeId,
          locked.intake_id,
          locked.item_id,
          previous.occurred_at_exact,
          String(Number(previous.handoff_revision)),
        ],
      );
      const restoredMethod = resolveRestoredHandoffMethod(
        previousMethodEvent.rows,
        locked.intake_handoff_method,
      );

      const custodyRows = await transaction.query<IntakeCustodyRow>(
        `SELECT id AS item_id, intake_id, work_state, completed_at, custody_state, handed_off_at
           FROM laundry_items
          WHERE store_id = $1
            AND intake_id = $2
            AND cancelled_at IS NULL
          ORDER BY id
          FOR UPDATE`,
        [storeId, locked.intake_id],
      );
      const activeBefore = custodyRows.rows;
      const handedOffBefore = activeBefore.filter((item) => (
        item.custody_state !== "STORE" && item.handed_off_at !== null
      ));
      const allHandedOffBefore = activeBefore.length > 0
        && handedOffBefore.length === activeBefore.length;
      if ((locked.intake_shipped_at !== null) !== allHandedOffBefore) {
        throw new IntakeServiceError(
          "HANDOFF_INTAKE_AGGREGATE_CONFLICT",
          "접수 인도 요약과 품목별 물리적 인도 상태가 일치하지 않습니다. 정정 후 다시 시도해 주세요.",
          409,
          { intakeId: locked.intake_id },
        );
      }

      const correctedAt = new Date().toISOString();
      const beforeHandoffRevision = Number(locked.handoff_revision);
      const beforeStorageRevision = Number(locked.storage_revision);
      const nextHandoffRevision = beforeHandoffRevision + 1;
      const nextStorageRevision = beforeStorageRevision + 1;
      await transaction.query(
        `INSERT INTO item_handoff_events (
           id, store_id, intake_id, laundry_item_id, action,
           outbound_handoff_method, from_custody_state, to_custody_state,
           before_handoff_revision, handoff_revision, item_updated_at_before,
           intake_version_before, payment_state_snapshot, tag_assignment_id,
           storage_location_id, storage_location_code, storage_location_label,
           storage_revision_before, reason, idempotency_key, actor_role, occurred_at
         ) VALUES (
           $1, $2, $3, $4, 'CORRECT_CUSTOMER_HANDOFF_TO_STORE',
           'STORE_PICKUP', 'CUSTOMER', 'STORE',
           $5, $6, $7::timestamptz,
           $8, $9::laundry_payment_state, $10,
           NULL, NULL, NULL,
           $11, $12, $13, 'LOCAL_API', $14::timestamptz
         )`,
        [
          randomUUID(),
          storeId,
          locked.intake_id,
          locked.item_id,
          beforeHandoffRevision,
          nextHandoffRevision,
          toDateTime(locked.item_updated_at),
          Number(locked.intake_version),
          locked.intake_payment_state,
          previous.tag_assignment_id,
          beforeStorageRevision,
          canonicalInput.reason,
          scopedEventKey("correction", idempotencyKey, locked.item_id),
          correctedAt,
        ],
      );

      const updatedItem = await transaction.query<{
        handoff_revision: number | string;
        storage_revision: number | string;
        updated_at: Date | string;
      }>(
        `UPDATE laundry_items
            SET custody_state = 'STORE',
                handed_off_at = NULL,
                shipped_at = NULL,
                handoff_revision = handoff_revision + 1,
                storage_location_id = NULL,
                stored_at = NULL,
                storage_revision = storage_revision + 1,${await laundryItemSheetColumnsReady(transaction)
                  // e2-0016: back in the store, the garment has not left by any method (its planned one is restored below).
                  ? "\n                actual_handoff_method = NULL," : ""}
                updated_at = $4::timestamptz
          WHERE store_id = $1
            AND id = $2
            AND handoff_revision = $3
          RETURNING handoff_revision, storage_revision, updated_at`,
        [storeId, locked.item_id, beforeHandoffRevision, correctedAt],
      );
      const updated = updatedItem.rows[0];
      if (!updated
        || Number(updated.handoff_revision) !== nextHandoffRevision
        || Number(updated.storage_revision) !== nextStorageRevision) {
        throw new IntakeServiceError(
          "STALE_HANDOFF_CORRECTION",
          "정정 처리 중 품목 인도 상태가 변경되었습니다. 상세를 새로 열어 다시 확인해 주세요.",
          409,
          { itemId: locked.item_id },
        );
      }
      if (restoredMethod.override !== locked.item_handoff_method_override) {
        // After custody returns to STORE under guard_native_item_handoff_projection, restore the pre-handoff
        // method override inside the same transaction so LOCKER/per-item intent is never left coerced to STORE_PICKUP.
        await transaction.query(
          `UPDATE laundry_items
              SET handoff_method_override = $4::outbound_handoff_method
            WHERE store_id = $1
              AND id = $2
              AND custody_state = 'STORE'
              AND handoff_revision = $3`,
          [storeId, locked.item_id, nextHandoffRevision, restoredMethod.override],
        );
      }

      await transaction.query(
        `INSERT INTO status_events (
           id, store_id, intake_id, laundry_item_id, event_type, idempotency_key,
           before_state, after_state, reason, actor_role, occurred_at
         ) VALUES (
           $1, $2, $3, $4, 'ITEM_CUSTOMER_HANDOFF_CORRECTED', $5,
           $6::jsonb, $7::jsonb, $8, 'LOCAL_API', $9::timestamptz
         )`,
        [
          randomUUID(),
          storeId,
          locked.intake_id,
          locked.item_id,
          `${HANDOFF_CORRECTION_SCOPE}:${idempotencyKey}:item:${locked.item_id}`,
          JSON.stringify({
            custodyState: "CUSTOMER",
            handedOffAt: toDateTime(locked.handed_off_at),
            handoffRevision: beforeHandoffRevision,
            handoffMethodOverride: locked.item_handoff_method_override,
            effectiveHandoffMethod: locked.effective_handoff_method,
            storageLocationId: null,
            storageRevision: beforeStorageRevision,
          }),
          JSON.stringify({
            custodyState: "STORE",
            handedOffAt: null,
            handoffRevision: nextHandoffRevision,
            handoffMethodOverride: restoredMethod.override,
            effectiveHandoffMethod: restoredMethod.effectiveHandoffMethod,
            methodRestoreSource: restoredMethod.source,
            storageLocationId: null,
            storageRevision: nextStorageRevision,
          }),
          canonicalInput.reason,
          correctedAt,
        ],
      );

      const aggregateResult = await transaction.query<AggregateRow>(
        `SELECT
           COUNT(*)::integer AS active_item_count,
           COUNT(*) FILTER (
             WHERE custody_state <> 'STORE' AND handed_off_at IS NOT NULL
           )::integer AS handed_off_item_count
         FROM laundry_items
         WHERE store_id = $1 AND intake_id = $2 AND cancelled_at IS NULL`,
        [storeId, locked.intake_id],
      );
      const activeItemCount = Number(aggregateResult.rows[0]?.active_item_count ?? 0);
      const handedOffItemCount = Number(aggregateResult.rows[0]?.handed_off_item_count ?? 0);
      const allHandedOff = activeItemCount > 0 && handedOffItemCount === activeItemCount;
      const intakeHandedOffAt = allHandedOff ? correctedAt : null;
      const nextIntakeVersion = Number(locked.intake_version) + 1;
      const updatedIntake = await transaction.query<{ version: number | string }>(
        `UPDATE laundry_intakes
            SET shipped_at = $3::timestamptz,
                version = version + 1,
                updated_at = $4::timestamptz
          WHERE store_id = $1 AND id = $2 AND version = $5
          RETURNING version`,
        [
          storeId,
          locked.intake_id,
          intakeHandedOffAt,
          correctedAt,
          Number(locked.intake_version),
        ],
      );
      if (Number(updatedIntake.rows[0]?.version ?? -1) !== nextIntakeVersion) {
        throw new IntakeServiceError(
          "STALE_HANDOFF_CORRECTION",
          "정정 처리 중 접수 상태가 변경되었습니다. 상세를 새로 열어 다시 확인해 주세요.",
          409,
          { intakeId: locked.intake_id },
        );
      }
      await transaction.query(
        `INSERT INTO status_events (
           id, store_id, intake_id, event_type, idempotency_key,
           before_state, after_state, reason, actor_role, occurred_at
         ) VALUES (
           $1, $2, $3, 'INTAKE_HANDOFF_CORRECTION_UPDATED', $4,
           $5::jsonb, $6::jsonb, $7, 'LOCAL_API', $8::timestamptz
         )`,
        [
          randomUUID(),
          storeId,
          locked.intake_id,
          `${HANDOFF_CORRECTION_SCOPE}:${idempotencyKey}:intake:${locked.intake_id}`,
          JSON.stringify({
            handedOffAt: toDateTime(locked.intake_shipped_at),
            handedOffItemCount: handedOffBefore.length,
            activeItemCount: activeBefore.length,
            allHandedOff: allHandedOffBefore,
            version: Number(locked.intake_version),
          }),
          JSON.stringify({
            handedOffAt: intakeHandedOffAt,
            handedOffItemCount,
            activeItemCount,
            allHandedOff,
            version: nextIntakeVersion,
          }),
          canonicalInput.reason,
          correctedAt,
        ],
      );

      const result: HandoffCorrectionResult = {
        itemId: locked.item_id,
        custodyState: "STORE",
        handedOffAt: null,
        handoffRevision: nextHandoffRevision,
        itemUpdatedAt: new Date(updated.updated_at).toISOString(),
        intakeId: locked.intake_id,
        intakeVersion: nextIntakeVersion,
      };
      await transaction.query(
        `UPDATE api_idempotency_keys
            SET response_body = $4::jsonb
          WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
        [storeId, HANDOFF_CORRECTION_SCOPE, idempotencyKey, JSON.stringify(result)],
      );
      return { result, replayed: false };
    });
  }
}
