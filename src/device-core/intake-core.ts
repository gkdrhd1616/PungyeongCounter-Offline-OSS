// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from "node:crypto";
import { getSeoulDateKey } from "@/domain/store-business-calendar";
import { intakeDeliveryPlanSchema } from "@/domain/intake-delivery-plan";
import { checkedIntakeDeliveryPlan, prepareIntakeDelivery, type IntakeDeliveryPreparation, type OrderHubDeliveryScheduleReader } from "@/server/intake-delivery-preparation";
import {
  hasSameCustomerIdentity,
  normalizeCustomerFullPhone,
  type CustomerIdentity,
  type CustomerIdentityCandidate,
} from "@/domain/customer-identity";
import {
  createIntakeSchema,
  type CreateIntakeInput,
  type IntakeDetail,
  type IntakeItemDetail,
  type IntakeSummary,
} from "@/domain/intake-contracts";
import { INTAKE_SUBMISSION_REJECTION_RESOURCE_TYPE, intakeSubmissionFailureReceiptSchema } from "@/domain/intake-submission-contracts";
import type { PaymentTiming } from "@/domain/payment-timing";
import { allocateTagLabels, isTagLabelRingLater, normalizeTagLabel } from "@/domain/tag-sequence";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { IntakeServiceError, isUniqueViolation } from "@/server/errors";
import {
  intakeDiscountFactsReady, intakeDiscountKind, recordIntakeDiscountFact,
  recordItemDiscountFact, recordPriceOperationHead, resolveIntakePricing,
} from "@/server/intake-pricing";
import type { DiscountRuleV1, IntakePricing } from "@/device-core/pricing/kernel";
import { readIntakeEffectivePricing } from "@/server/intake-effective-pricing";
import { insertIntakeProcessLines, loadIntakeProcessLines } from "@/server/intake-process-lines";
import { readItemAttributes } from "@/server/intake-item-attributes";
import { resolveItemOptionSnapshots } from "@/device-core/pricing/item-option-snapshots";
import { findLatestTagLabel } from "@/server/tag-service";
import {
  findCustomerIdentityCandidates,
  toCustomerIdentityReviewCandidates,
} from "@/server/customer-identity-service";

export type SummaryRow = {
  id: string;
  version: number | string;
  intake_no: string;
  intake_state: IntakeSummary["intakeState"];
  work_state: IntakeSummary["workState"];
  item_count: number | string;
  shipped_item_count: number | string;
  tags: string[] | null;
  customer_name: string;
  customer_phone: string | null;
  /** SQL DATE is selected as YYYY-MM-DD text; it is not a timezone-bearing instant. */
  expected_delivery_date: string | null;
  subtotal_won: number | string;
  discount_basis_points: number | string;
  discount_won: number | string;
  service_fee_won: number | string;
  total_won: number | string;
  pricing_complete: boolean;
  pricing_has_starting_price: boolean;
  created_at: Date | string;
  confirmed_at: Date | string | null;
  shipped_at: Date | string | null;
};

type DetailRow = {
  id: string;
  version: number | string;
  intake_no: string;
  source: IntakeDetail["source"];
  source_order_id: string | null;
  intake_state: IntakeDetail["intakeState"];
  work_state: IntakeDetail["workState"];
  hold_state: IntakeDetail["holdState"];
  sync_state: IntakeDetail["syncState"];
  outbound_handoff_method: IntakeDetail["outboundHandoffMethod"];
  delivery_plan_snapshot?: unknown;
  shipped_at: Date | string | null;
  expected_delivery_date: string | null;
  subtotal_won: number | string;
  discount_basis_points: number | string;
  discount_won: number | string;
  service_fee_won: number | string;
  total_won: number | string;
  pricing_complete: boolean;
  pricing_has_starting_price: boolean;
  created_at: Date | string;
  confirmed_at: Date | string | null;
  customer_id: string;
  customer_name: string;
  customer_phone: string | null;
  customer_address: string | null;
  customer_memo: string | null;
  item_count: number | string;
  shipped_item_count: number | string;
  tags: string[] | null;
};

type ItemDetailRow = {
  id: string;
  item_updated_at: Date | string;
  item_seq: number | string;
  item_name: string;
  treatment: string | null;
  color_or_features: string | null;
  attribute_snapshot?: unknown;
  catalog_item_id: string | null;
  laundry_method_id: string | null;
  payment_timing_snapshot: PaymentTiming | null;
  pricing_override_won_snapshot: number | string | null;
  pricing_override_source: "METHOD" | "MANUAL" | null;
  catalog_item_name_snapshot: string | null;
  base_price_won_snapshot: number | string | null;
  surcharge_won_snapshot: number | string | null;
  list_price_won_snapshot: number | string | null;
  discount_won_snapshot: number | string | null;
  final_price_won_snapshot: number | string | null;
  legacy_item_price_revision: number | string;
  price_status_snapshot: string | null;
  price_is_starting_snapshot: boolean | null;
  tag_label: string | null;
  tag_provider: string | null;
  work_state: IntakeItemDetail["workState"];
  hold_state: IntakeItemDetail["holdState"];
  completed_at: Date | string | null;
  effective_handoff_method: IntakeItemDetail["outboundHandoffMethod"];
  custody_state: IntakeItemDetail["custodyState"];
  handed_off_at: Date | string | null;
  handoff_revision: number | string;
  shipped_at: Date | string | null;
  cancelled_at: Date | string | null;
};

type IdempotencyRow = {
  id: string;
  request_sha256: string;
  resource_id: string;
  resource_type: string;
  response_body: unknown;
};

type CustomerIdentityRow = {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  memo: string | null;
};

const CREATE_SCOPE = "intake.create.v1";
const CONFIRM_SCOPE = "intake.confirm.v1";

function requestHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function toSummary(
  row: SummaryRow,
  items: IntakeSummary["items"] = [],
): IntakeSummary {
  return {
    id: row.id,
    version: Number(row.version),
    intakeNo: row.intake_no,
    intakeState: row.intake_state,
    workState: row.work_state,
    itemCount: Number(row.item_count),
    shippedItemCount: Number(row.shipped_item_count),
    tags: row.tags ?? [],
    items,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    expectedDeliveryDate: row.expected_delivery_date,
    subtotalWon: Number(row.subtotal_won),
    discountBasisPoints: Number(row.discount_basis_points),
    discountWon: Number(row.discount_won),
    serviceFeeWon: Number(row.service_fee_won),
    totalWon: Number(row.total_won),
    pricingComplete: row.pricing_complete,
    hasStartingPriceItems: row.pricing_has_starting_price,
    createdAt: new Date(row.created_at).toISOString(),
    confirmedAt: toDateTime(row.confirmed_at),
    shippedAt: toDateTime(row.shipped_at),
  };
}

export function toDateTime(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function makeIntakeNo(now: Date, id: string): string {
  const date = getSeoulDateKey(now).replaceAll("-", "");
  return `LC-${date}-${id.slice(0, 8).toUpperCase()}`;
}

/**
 * D③-1 overlap warning: tag numbers are reused, so a new tag is
 * checked against this many of the store's most recent assignments (ORDER BY assigned_at DESC, id DESC; released rows
 * and every provider included). It lives in this essential input because every creation runs it, the device's too; the
 * server's item addition, tag replacement and format 3 receive use the same functions.
 */
export const RECENT_TAG_OVERLAP_WINDOW = 9_999;
export const TAG_RECENT_OVERLAP_MESSAGE = "최근 택 9,999개 안에 같은 번호·같은 색 택이 있습니다. 확인한 뒤 그대로 쓰거나 번호를 바꿔 주세요.";
export const TAG_RESERVED_BY_OFFLINE_LEDGER_MESSAGE =
  "이 매장은 오프라인 접수 장부가 켜져 있어 이미 쓴 택번호를 다시 쓸 수 없습니다. 다른 번호를 입력해 주세요.";
const TAG_ALREADY_USED_MESSAGE = "이미 사용한 택번호입니다. 사용한 적 없는 새 번호를 입력해 주세요.";

/**
 * One earlier assignment a new tag overlaps: same number, and the same color or a color not known on either side.
 * tagAssignmentId names that exact earlier assignment; staff confirm overlaps by these ids.
 */
export type RecentTagOverlap = {
  tagAssignmentId: string; tagLabel: string; colorCode: string | null; intakeNo: string; itemName: string; assignedAt: string;
};
/** A tag about to be written: its normalized number and the item's 번호택 color code (null when the item has none). */
export type TagCandidate = { tagLabel: string; colorCode: string | null };
/**
 * What the database holds of e2-0008: the color_code column, and whether the old store-wide label uniqueness index is
 * still there (a database without the step; it keeps the old "a label is used once per store" behavior).
 */
export type TagAssignmentSchema = { colorColumn: boolean; labelUnique: boolean };

export async function readTagAssignmentSchema(queryable: QueryExecutor): Promise<TagAssignmentSchema> {
  const row = (await queryable.query<{ color_column: boolean; label_unique: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public.tag_assignments'::regclass
         AND a.attname = 'color_code' AND a.attnum > 0 AND NOT a.attisdropped) AS color_column,
       to_regclass('public.idx_tag_assignments_store_normalized_label') IS NOT NULL AS label_unique`,
  )).rows[0];
  return { colorColumn: row?.color_column === true, labelUnique: row?.label_unique === true };
}

/** Whether laundry_items has the garment sheet's intake_channel column (schema step e2-0016). */
async function hasLaundryItemIntakeChannel(queryable: QueryExecutor): Promise<boolean> {
  const row = (await queryable.query<{ present: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public.laundry_items'::regclass
       AND a.attname = 'intake_channel' AND a.attnum > 0 AND NOT a.attisdropped) AS present`,
  )).rows[0];
  return row?.present === true;
}

/** The per-store serialization point of every tag write that checks overlaps; taken before the check (transaction scope). */
export async function lockStoreTagAssignments(queryable: QueryExecutor, storeId: string): Promise<void> {
  await queryable.query("SELECT pg_advisory_xact_lock(hashtextextended('counter-tag-assign:' || $1::text, 0))", [storeId]);
}

/** Read only: each of the store's most recent RECENT_TAG_OVERLAP_WINDOW assignments a candidate overlaps, newest first. */
export async function findRecentTagOverlaps(
  queryable: QueryExecutor, storeId: string, candidates: readonly TagCandidate[], schema: TagAssignmentSchema,
): Promise<RecentTagOverlap[]> {
  if (candidates.length === 0) return [];
  const rows = (await queryable.query<{
    tag_assignment_id: string; tag_label: string; color_code: string | null; intake_no: string; item_name: string;
    assigned_at: Date | string;
  }>(
    `WITH recent AS (
       SELECT tag.id, tag.laundry_item_id, upper(btrim(tag.tag_label)) AS label,
         ${schema.colorColumn ? "tag.color_code" : "NULL::text"} AS color_code, tag.assigned_at
       FROM tag_assignments tag
       WHERE tag.store_id = $1::uuid
       ORDER BY tag.assigned_at DESC, tag.id DESC
       LIMIT ${RECENT_TAG_OVERLAP_WINDOW}
     )
     SELECT recent.id AS tag_assignment_id, recent.label AS tag_label, recent.color_code, intake.intake_no,
       item.item_name, recent.assigned_at
     FROM recent
     JOIN unnest($2::text[], $3::text[]) AS wanted(label, color_code)
       ON wanted.label = recent.label
      AND (wanted.color_code IS NULL OR recent.color_code IS NULL OR wanted.color_code = recent.color_code)
     JOIN laundry_items item ON item.store_id = $1::uuid AND item.id = recent.laundry_item_id
     JOIN laundry_intakes intake ON intake.store_id = item.store_id AND intake.id = item.intake_id
     ORDER BY recent.assigned_at DESC, recent.id DESC`,
    [storeId, candidates.map((candidate) => normalizeTagLabel(candidate.tagLabel.trim())),
      candidates.map((candidate) => candidate.colorCode)],
  )).rows;
  return rows.map((row) => ({
    tagAssignmentId: row.tag_assignment_id, tagLabel: row.tag_label, colorCode: row.color_code, intakeNo: row.intake_no,
    itemName: row.item_name, assignedAt: new Date(row.assigned_at).toISOString(),
  }));
}

/**
 * 409 TAG_RECENT_OVERLAP (nothing written) unless the overlaps read now, under the store's tag lock, are exactly the
 * earlier assignments staff confirmed: the same set of tagAssignmentIds the warning showed. A confirmation never stands
 * for a number as such, so an overlap that appeared after the warning (another save of the same number) is not passed
 * by the old confirmation; any difference answers with the current list.
 */
export function assertRecentTagOverlapsConfirmed(
  overlaps: readonly RecentTagOverlap[], confirmedTagOverlapIds: readonly string[] | undefined,
): void {
  if (overlaps.length === 0) return;
  const confirmed = new Set((confirmedTagOverlapIds ?? []).map((id) => id.toLowerCase()));
  const current = new Set(overlaps.map((overlap) => overlap.tagAssignmentId.toLowerCase()));
  if (current.size === confirmed.size && [...current].every((id) => confirmed.has(id))) return;
  throw new IntakeServiceError("TAG_RECENT_OVERLAP", TAG_RECENT_OVERLAP_MESSAGE, 409,
    { disposition: "NOT_APPLIED", tagOverlaps: overlaps.map((overlap) => ({ ...overlap })) });
}

/**
 * What the write-side check found: the e2-0008 schema and (D③-2) the overlaps the request's confirmation passed, read
 * under the store's tag lock, newest first; [] when nothing needed one (including a confirmation whose overlap has since
 * left the window, which passes nothing).
 */
export type CheckedTagAssignments = TagAssignmentSchema & { confirmedOverlaps: RecentTagOverlap[] };

/**
 * D③-2: the audit of a used [그래도 쓰기], spread into a writer's existing record (INTAKE_CREATED and TAG_REPLACED
 * after_state, the item addition's result_body). Empty when no confirmation passed an overlap, so a record without one
 * keeps its exact bytes.
 */
export function tagOverlapConfirmationAudit(confirmedOverlaps: readonly RecentTagOverlap[]): {
  tagOverlapConfirmation?: { window: number; overlaps: RecentTagOverlap[] };
} {
  return confirmedOverlaps.length === 0 ? {} : { tagOverlapConfirmation: {
    window: RECENT_TAG_OVERLAP_WINDOW, overlaps: confirmedOverlaps.map((overlap) => ({ ...overlap })) } };
}

/**
 * The write-side check of every new tag: takes the per-store tag lock, then refuses an unconfirmed recent overlap. On a
 * database without e2-0008 (the store-wide label index is still there) a label used before is refused as before
 * (409 TAG_ALREADY_USED), since the index would refuse it anyway. Returns what the database holds of e2-0008 and the
 * overlaps the confirmation passed.
 */
export async function checkNewTagAssignments(
  queryable: QueryExecutor, storeId: string, candidates: readonly TagCandidate[],
  confirmedTagOverlapIds: readonly string[] | undefined,
): Promise<CheckedTagAssignments> {
  await lockStoreTagAssignments(queryable, storeId);
  const schema = await readTagAssignmentSchema(queryable);
  if (schema.labelUnique) {
    const used = await queryable.query<{ id: string }>(`SELECT id FROM tag_assignments
      WHERE store_id=$1::uuid AND upper(btrim(tag_label))=ANY($2::text[]) LIMIT 1`,
    [storeId, candidates.map((candidate) => normalizeTagLabel(candidate.tagLabel.trim()))]);
    if (used.rows[0]) throw new IntakeServiceError("TAG_ALREADY_USED", TAG_ALREADY_USED_MESSAGE, 409);
    return { ...schema, confirmedOverlaps: [] };
  }
  const overlaps = await findRecentTagOverlaps(queryable, storeId, candidates, schema);
  assertRecentTagOverlapsConfirmed(overlaps, confirmedTagOverlapIds);
  return { ...schema, confirmedOverlaps: overlaps };
}

/**
 * The tag error a unique violation on a tag write stands for, or null: the opt-in offline intake ledger (its claim or
 * reservation key; db/offline-intake-central keeps every used number claimed) or, on a database without e2-0008, the
 * old store-wide label index.
 */
export function tagWriteConflictError(error: unknown): IntakeServiceError | null {
  if (isUniqueViolation(error, "counter_offline_intake_tag_claims_pkey")
    || isUniqueViolation(error, "counter_offline_intake_reserved_tags_pkey")) {
    return new IntakeServiceError("TAG_RESERVED_BY_OFFLINE_LEDGER", TAG_RESERVED_BY_OFFLINE_LEDGER_MESSAGE, 409);
  }
  if (isUniqueViolation(error, "idx_tag_assignments_store_normalized_label")) {
    return new IntakeServiceError("TAG_ALREADY_USED", TAG_ALREADY_USED_MESSAGE, 409);
  }
  return null;
}

async function resolveTagLabels(
  transaction: QueryExecutor,
  storeId: string,
  input: CreateIntakeInput,
): Promise<string[]> {
  if (!input.lastTagLabel) {
    return input.items.map((item) => normalizeTagLabel(item.tagLabel as string));
  }

  const lockedStore = await transaction.query<{ id: string }>(
    "SELECT id FROM stores WHERE id = $1 FOR UPDATE",
    [storeId],
  );
  if (!lockedStore.rows[0]) {
    throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
  }

  // D③-1: the store's most recent tag (by time) decides staleness on the ring. Only a latest tag later than the
  // client's last tag refuses; a typed start ahead of the latest stays allowed.
  const latestTagLabel = await findLatestTagLabel(transaction, storeId);
  if (latestTagLabel && isTagLabelRingLater(latestTagLabel, input.lastTagLabel)) {
    throw new IntakeServiceError(
      "LAST_TAG_LABEL_STALE",
      `마지막 태그 ${input.lastTagLabel} 뒤에 이 매장에서 태그 ${latestTagLabel}을 이미 사용했습니다. 새로고침 후 다시 입력해 주세요.`,
      409,
    );
  }

  // The ring has no end (99-000 → 01-001): only a last tag that is not on the ring (another 00-NNN) gets here.
  const labels = allocateTagLabels(input.lastTagLabel, input.items.length);
  if (!labels) {
    throw new IntakeServiceError(
      "TAG_SEQUENCE_EXHAUSTED",
      `마지막 태그 ${input.lastTagLabel}에서 다음 태그 번호를 정할 수 없습니다. 시작 택을 다시 입력해 주세요.`,
      409,
    );
  }
  return labels;
}

async function findSummary(
  queryable: QueryExecutor,
  storeId: string,
  intakeId: string,
): Promise<IntakeSummary | null> {
  const result = await queryable.query<SummaryRow>(
    `SELECT
       intake.id,
       intake.version,
       intake.intake_no,
       intake.intake_state,
       intake.work_state,
       (
         SELECT COUNT(*)::integer
         FROM laundry_items item
         WHERE item.intake_id = intake.id
           AND item.store_id = intake.store_id
           AND item.cancelled_at IS NULL
       ) AS item_count,
       (
         SELECT COUNT(*)::integer
         FROM laundry_items item
         WHERE item.intake_id = intake.id
           AND item.store_id = intake.store_id
           AND item.cancelled_at IS NULL
           AND item.shipped_at IS NOT NULL
       ) AS shipped_item_count,
       COALESCE(
         (
           SELECT array_agg(tag.tag_label ORDER BY item.item_seq)
           FROM laundry_items item
           JOIN tag_assignments tag
             ON tag.laundry_item_id = item.id
            AND tag.store_id = item.store_id
            AND tag.released_at IS NULL
           WHERE item.intake_id = intake.id
             AND item.store_id = intake.store_id
             AND item.cancelled_at IS NULL
         ),
         ARRAY[]::text[]
       ) AS tags,
       intake.customer_name_snapshot AS customer_name,
       intake.customer_phone_snapshot AS customer_phone,
       to_char(intake.expected_delivery_date, 'YYYY-MM-DD') AS expected_delivery_date,
       intake.subtotal_won,
       intake.discount_basis_points,
       intake.discount_won,
       intake.service_fee_won,
       intake.total_won,
       intake.pricing_complete,
       intake.pricing_has_starting_price,
       intake.created_at,
       intake.confirmed_at,
       intake.shipped_at
     FROM laundry_intakes intake
     JOIN customers customer
       ON customer.id = intake.customer_id
      AND customer.store_id = intake.store_id
     WHERE intake.store_id = $1 AND intake.id = $2
     LIMIT 1`,
    [storeId, intakeId],
  );
  return result.rows[0] ? toSummary(result.rows[0]) : null;
}

export async function findDetail(
  queryable: QueryExecutor,
  storeId: string,
  intakeId: string,
): Promise<IntakeDetail | null> {
  const detailResult = await queryable.query<DetailRow>(
    `SELECT
       intake.id,
       intake.version,
       intake.intake_no,
       intake.source,
       intake.source_order_id,
       intake.intake_state,
       intake.work_state,
       intake.hold_state,
       intake.sync_state,
       intake.outbound_handoff_method,
       to_jsonb(intake)->'delivery_plan_snapshot' AS delivery_plan_snapshot,
       intake.shipped_at,
       to_char(intake.expected_delivery_date, 'YYYY-MM-DD') AS expected_delivery_date,
       intake.subtotal_won,
       intake.discount_basis_points,
       intake.discount_won,
       intake.service_fee_won,
       intake.total_won,
       intake.pricing_complete,
       intake.pricing_has_starting_price,
       intake.created_at,
       intake.confirmed_at,
       customer.id AS customer_id,
       intake.customer_name_snapshot AS customer_name,
       intake.customer_phone_snapshot AS customer_phone,
       intake.customer_address_snapshot AS customer_address,
       intake.customer_memo_snapshot AS customer_memo,
       (
         SELECT COUNT(*)::integer
         FROM laundry_items item
         WHERE item.intake_id = intake.id
           AND item.store_id = intake.store_id
           AND item.cancelled_at IS NULL
       ) AS item_count,
       (
         SELECT COUNT(*)::integer
         FROM laundry_items item
         WHERE item.intake_id = intake.id
           AND item.store_id = intake.store_id
           AND item.cancelled_at IS NULL
           AND item.shipped_at IS NOT NULL
       ) AS shipped_item_count,
       COALESCE(
         (
           SELECT array_agg(tag.tag_label ORDER BY item.item_seq)
           FROM laundry_items item
           JOIN tag_assignments tag
             ON tag.laundry_item_id = item.id
            AND tag.store_id = item.store_id
            AND tag.released_at IS NULL
           WHERE item.intake_id = intake.id
             AND item.store_id = intake.store_id
             AND item.cancelled_at IS NULL
         ),
         ARRAY[]::text[]
       ) AS tags
     FROM laundry_intakes intake
     JOIN customers customer
       ON customer.id = intake.customer_id
      AND customer.store_id = intake.store_id
     WHERE intake.store_id = $1 AND intake.id = $2
     LIMIT 1`,
    [storeId, intakeId],
  );
  const row = detailResult.rows[0];
  if (!row) return null;

  const itemResult = await queryable.query<ItemDetailRow>(
    `SELECT
       item.id,
       item.updated_at AS item_updated_at,
       item.item_seq,
       item.item_name,
       item.treatment,
       item.color_or_features,
       to_jsonb(item)->'attribute_snapshot' AS attribute_snapshot,
       item.catalog_item_id,
       item.laundry_method_id,
       item.pricing_override_won_snapshot,
       item.pricing_override_source,
       item.catalog_item_name_snapshot,
       item.base_price_won_snapshot,
       item.surcharge_won_snapshot,
       item.list_price_won_snapshot,
       item.discount_won_snapshot,
       item.final_price_won_snapshot,
       COALESCE((
         SELECT max(correction.item_price_revision)
         FROM native_legacy_item_price_corrections correction
         WHERE correction.store_id = item.store_id
           AND correction.intake_id = item.intake_id
           AND correction.item_id = item.id
       ), 0)::text AS legacy_item_price_revision,
       item.price_status_snapshot,
       item.price_is_starting_snapshot,
       to_jsonb(item)->>'payment_timing_snapshot' AS payment_timing_snapshot,
       tag.tag_label,
       tag.provider AS tag_provider,
       item.work_state,
       item.hold_state,
       item.completed_at,
       COALESCE(item.handoff_method_override, intake.outbound_handoff_method)
         AS effective_handoff_method,
       item.custody_state,
       item.handed_off_at,
       item.handoff_revision,
       item.shipped_at,
       item.cancelled_at
     FROM laundry_items item
     JOIN laundry_intakes intake
       ON intake.id = item.intake_id
      AND intake.store_id = item.store_id
     LEFT JOIN tag_assignments tag
       ON tag.laundry_item_id = item.id
      AND tag.store_id = item.store_id
      AND tag.released_at IS NULL
     WHERE item.store_id = $1 AND item.intake_id = $2
     ORDER BY item.item_seq, item.id`,
    [storeId, intakeId],
  );

  const processLines = itemResult.rows.some((item) => item.price_status_snapshot === "MULTI_PROCESS")
    ? await loadIntakeProcessLines(queryable, storeId, intakeId)
    : new Map<string, NonNullable<IntakeItemDetail["processLines"]>>();
  const effectivePricing = await readIntakeEffectivePricing(queryable, storeId, intakeId);
  return {
    ...(effectivePricing ? { effectivePricing } : {}),
    id: row.id,
    version: Number(row.version),
    intakeNo: row.intake_no,
    source: row.source,
    sourceOrderId: row.source_order_id,
    intakeState: row.intake_state,
    workState: row.work_state,
    holdState: row.hold_state,
    syncState: row.sync_state,
    outboundHandoffMethod: row.outbound_handoff_method,
    ...(row.delivery_plan_snapshot == null ? {} : { deliveryPlan: intakeDeliveryPlanSchema.parse(row.delivery_plan_snapshot) }),
    shippedAt: toDateTime(row.shipped_at),
    expectedDeliveryDate: row.expected_delivery_date,
    subtotalWon: effectivePricing?.subtotalWon ?? Number(row.subtotal_won),
    discountBasisPoints: Number(row.discount_basis_points),
    discountWon: effectivePricing?.discountWon ?? Number(row.discount_won),
    serviceFeeWon: effectivePricing?.serviceFeeWon ?? Number(row.service_fee_won),
    totalWon: effectivePricing?.totalWon ?? Number(row.total_won),
    pricingComplete: effectivePricing?.pricingComplete ?? row.pricing_complete,
    hasStartingPriceItems: effectivePricing?.hasStartingPrice ?? row.pricing_has_starting_price,
    createdAt: new Date(row.created_at).toISOString(),
    confirmedAt: toDateTime(row.confirmed_at),
    customer: {
      id: row.customer_id,
      name: row.customer_name,
      phone: row.customer_phone,
      address: row.customer_address,
      memo: row.customer_memo,
    },
    itemCount: Number(row.item_count),
    shippedItemCount: Number(row.shipped_item_count),
    tags: row.tags ?? [],
    items: itemResult.rows.map((item) => ({
      id: item.id,
      itemUpdatedAt: new Date(item.item_updated_at).toISOString(),
      itemSeq: Number(item.item_seq),
      itemName: item.item_name,
      treatment: item.treatment,
      colorOrFeatures: item.color_or_features,
      ...(item.attribute_snapshot == null ? {} : { attributes: readItemAttributes(item.attribute_snapshot) }),
      catalogItemId: item.catalog_item_id,
      laundryMethodId: item.laundry_method_id,
      paymentTiming: item.payment_timing_snapshot ?? null,
      manualPriceWon: item.pricing_override_won_snapshot === null ? null : Number(item.pricing_override_won_snapshot),
      pricingOverrideSource: item.pricing_override_source,
      catalogItemName: item.catalog_item_name_snapshot,
      basePriceWon: item.base_price_won_snapshot === null ? null : Number(item.base_price_won_snapshot),
      surchargeWon: item.surcharge_won_snapshot === null ? null : Number(item.surcharge_won_snapshot),
      listPriceWon: item.list_price_won_snapshot === null ? null : Number(item.list_price_won_snapshot),
      discountWon: item.discount_won_snapshot === null ? null : Number(item.discount_won_snapshot),
      finalPriceWon: item.final_price_won_snapshot === null ? null : Number(item.final_price_won_snapshot),
      legacyItemPriceRevision: String(item.legacy_item_price_revision),
      priceStatus: item.price_status_snapshot,
      isStartingPrice: item.price_is_starting_snapshot,
      tagLabel: item.tag_label,
      tagProvider: item.tag_provider,
      workState: item.work_state,
      holdState: item.hold_state,
      completedAt: toDateTime(item.completed_at),
      outboundHandoffMethod: item.effective_handoff_method,
      custodyState: item.custody_state,
      handedOffAt: toDateTime(item.handed_off_at),
      handoffRevision: Number(item.handoff_revision),
      shippedAt: toDateTime(item.shipped_at),
      cancelledAt: toDateTime(item.cancelled_at),
      ...(processLines.has(item.id) ? { processLines: processLines.get(item.id) } : {}),
    })),
  };
}

async function reserveIdempotencyKey(input: {
  queryable: QueryExecutor;
  storeId: string;
  scope: string;
  key: string;
  hash: string;
  resourceId: string;
  originalId?: string;
}): Promise<{ replayed: boolean; resourceId: string }> {
  const inserted = await input.queryable.query<IdempotencyRow>(
    `INSERT INTO api_idempotency_keys (
       id, store_id, scope, idempotency_key, request_sha256, resource_type, resource_id
     ) VALUES ($1, $2, $3, $4, $5, 'laundry_intake', $6)
     ON CONFLICT (store_id, scope, idempotency_key) DO NOTHING
     RETURNING request_sha256, resource_id`,
    [input.originalId ?? randomUUID(), input.storeId, input.scope, input.key, input.hash, input.resourceId],
  );
  if (inserted.rows[0]) return { replayed: false, resourceId: input.resourceId };

  const existing = await input.queryable.query<IdempotencyRow>(
    `SELECT id, request_sha256, resource_id, resource_type,
            to_jsonb(api_idempotency_keys)->'response_body' AS response_body
     FROM api_idempotency_keys
     WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
    [input.storeId, input.scope, input.key],
  );
  const record = existing.rows[0];
  if (!record || record.request_sha256 !== input.hash) {
    throw new IntakeServiceError(
      "IDEMPOTENCY_KEY_REUSED",
      "같은 Idempotency-Key를 다른 요청에 다시 사용할 수 없습니다.",
      409,
    );
  }
  if (input.scope === CREATE_SCOPE && record.resource_type === INTAKE_SUBMISSION_REJECTION_RESOURCE_TYPE) {
    const failure = intakeSubmissionFailureReceiptSchema.safeParse(record.response_body);
    if (!failure.success || record.resource_id !== record.id || failure.data.error.createKey !== input.key
      || failure.data.error.requestSha256 !== input.hash) {
      throw new IntakeServiceError("SUBMISSION_RECORD_BROKEN", "종료된 접수 요청 기록을 확인해야 합니다. 보낸 저장 요청을 보존해 주세요.", 500);
    }
    throw new IntakeServiceError(failure.data.error.code, failure.data.error.message, failure.data.status, failure.data.error);
  }
  return { replayed: true, resourceId: record.resource_id };
}

function throwCustomerIdentityReview(candidates: CustomerIdentityCandidate[], message: string): never {
  throw new IntakeServiceError(
    "CUSTOMER_IDENTITY_REVIEW_REQUIRED",
    message,
    409,
    { candidates: toCustomerIdentityReviewCandidates(candidates) },
  );
}

export async function assertCustomerSnapshotIdentityAllowed(
  queryable: QueryExecutor,
  storeId: string,
  customerId: string,
  nextIdentity: CustomerIdentity,
): Promise<void> {
  const currentResult = await queryable.query<CustomerIdentityRow>(
    `SELECT id,
            name,
            phone_normalized AS phone,
            address_snapshot->>'address' AS address,
            address_snapshot->>'memo' AS memo
       FROM customers
      WHERE store_id = $1 AND id = $2
      FOR UPDATE`,
    [storeId, customerId],
  );
  const current = currentResult.rows[0];
  if (!current) {
    throw new IntakeServiceError("CUSTOMER_NOT_FOUND", "선택한 고객을 찾을 수 없습니다.", 404);
  }
  if (hasSameCustomerIdentity(current, nextIdentity)) return;
  const candidates = await findCustomerIdentityCandidates(
    queryable,
    storeId,
    nextIdentity,
    { excludeCustomerId: customerId, lockRows: true },
  );
  if (candidates.length > 0) {
    throwCustomerIdentityReview(
      candidates,
      "변경하려는 이름과 전체 연락처를 가진 다른 고객이 있습니다. 고객 합치기는 자동으로 처리하지 않습니다.",
    );
  }
}

/** The pickup and delivery capability create() uses (WP4 PR5). IntakeCore imports no OrderHub module: the web
 * IntakeService injects the OrderHub implementation, and the historical materializer injects none. An input that needs
 * a missing capability is refused at the start of create(), before prepareIntakeDelivery, whose catch would otherwise
 * swallow a failing schedule read. The pickup values are opaque here; only the implementation reads them. */
export type IntakePickupDeliveryPort = {
  readSchedule: OrderHubDeliveryScheduleReader;
  preverifyPickupSource(database: LaundryDatabase, storeId: string, input: CreateIntakeInput): Promise<unknown>;
  checkPickupSource(tx: QueryExecutor, storeId: string, input: CreateIntakeInput, preverification: unknown): Promise<unknown>;
  recordPickupBinding(tx: QueryExecutor, storeId: string, intakeId: string, binding: unknown): Promise<void>;
};

/** 0.0.719 chosen discount rules. IntakeCore imports no rule storage module: the web
 * IntakeService injects the central implementation, and the historical replay (the device candidate, the device's
 * expected plan hash and the central replay, S6 B2) injects the device implementation, which also checks each stored
 * revision's content hash (both in src/server/intake-discount-rules.ts). A creation without a port refuses a request
 * with discountRuleIds before anything is written. The evidence value is opaque here; only the implementation builds
 * and writes it. */
export type IntakeDiscountRulePort = {
  /** Each chosen rule's latest ACTIVE revision, read in the creation transaction (else 409 DISCOUNT_RULE_NOT_ACTIVE). The
   * device implementation also refuses with 409 DISCOUNT_RULE_CONTENT_MISMATCH when a copied revision's content no longer
   * matches its content_sha256. */
  readChosenRules(tx: QueryExecutor, storeId: string, ruleIds: readonly string[]): Promise<readonly DiscountRuleV1[]>;
  /** Pure: the rows to store for the priced intake; throws before any write when they could not describe it. */
  buildEvidence(pricing: IntakePricing, rules: readonly DiscountRuleV1[]): unknown;
  /** Writes the evidence under the intake's INTAKE_CREATE head in the same transaction. */
  recordEvidence(tx: QueryExecutor, storeId: string, intakeId: string, evidence: unknown): Promise<void>;
};

export type IntakeCoreOptions = {
  localOriginal?: {
    create(tx: QueryExecutor, storeId: string, intakeId: string, input: CreateIntakeInput, scope: string): Promise<void>;
    confirm(tx: QueryExecutor, storeId: string, intakeId: string): Promise<void>;
  };
  /** Internal replay of one verified, ordinary device original. Never read from a web create/confirm DTO. */
  verifiedOriginal?: Readonly<{
    intakeId: string; customerId: string; createId: string; confirmId: string; createdAt: string; confirmedAt: string;
    items: ReadonlyArray<{ id: string; tagId: string; assignedAt: string }>;
  }>;
  readSchedule?: OrderHubDeliveryScheduleReader;
  prepared?: IntakeDeliveryPreparation;
  /** Private historical replay only: its captured masters must never be seeded. */
  initializeMethods?: false;
  /** Private historical replay only: a device-local candidate records no discount facts (migration 056). It means only
   * that: chosen discount rules are decided by `discountRules` alone (S6 B2). */
  recordDiscountFacts?: false;
  /** Server-only: an outer submit transaction checked a selected pickup source against OrderHub before its own
   * store lock. When given, create() never reads the provider; it only compares this result inside the lock. */
  pickupPreverification?: unknown;
  /** Absent on the device: a pickup source, or a delivery plan without `prepared` or `readSchedule`, is refused. */
  pickupDelivery?: IntakePickupDeliveryPort;
  /** The web IntakeService and the historical replay give one (S6 B2). Absent: a request with discountRuleIds is refused. */
  discountRules?: IntakeDiscountRulePort;
  /** Server-only: each item's 번호택 (NUMBER_TAG v1) color code by item index, taken from the
   * request's verified physical tags; null or absent for an item without one. Stored as tag_assignments.color_code and
   * used by the recent-overlap check. Never read from a create DTO. */
  tagColorCodes?: readonly (string | null)[];
};

export class IntakeCore {
  constructor(protected readonly database: LaundryDatabase, private readonly deliveryOptions: IntakeCoreOptions = {}) {}

  async create(input: CreateIntakeInput, storeId: string, idempotencyKey: string, execution?: {
    // Server-only V2 transaction extension; never parsed from a v1 HTTP body.
    scope: "intake.create.products.v2";
    requestSha256: string;
    deliveryInputSha256: string;
    forceBaseProcessItemIndices: readonly number[];
    afterItemsSaved: (transaction: QueryExecutor, intakeId: string, pricing: import("@/server/intake-pricing").IntakePricing) => Promise<void>;
  }): Promise<{
    intake: IntakeSummary;
    replayed: boolean;
  }> {
    const parsed = createIntakeSchema.parse(input);
    const inputHash = requestHash(parsed);
    const hash = execution?.requestSha256 ?? inputHash;
    const createScope = execution?.scope ?? CREATE_SCOPE;
    const original = this.deliveryOptions.verifiedOriginal;
    const intakeId = original?.intakeId ?? randomUUID();
    if (original && (execution || original.items.length !== parsed.items.length)) throw new Error("INVALID_VERIFIED_INTAKE");
    const pickupDelivery = this.deliveryOptions.pickupDelivery;
    const readSchedule = this.deliveryOptions.readSchedule ?? pickupDelivery?.readSchedule;
    if (parsed.deliveryPlan !== undefined && this.deliveryOptions.prepared === undefined && readSchedule === undefined) {
      throw new IntakeServiceError("DELIVERY_PREPARATION_UNCONFIRMED", "배송 예정 확인 결과를 찾을 수 없습니다.", 500);
    }
    if (parsed.orderHubPickupSource !== undefined && pickupDelivery === undefined) {
      throw new IntakeServiceError("ORDERHUB_PICKUP_NOT_CONFIGURED", "수거 원본의 지점 연결을 확인하지 못했습니다.", 503);
    }
    // 0.0.719 sections 1-4 and S6 B2: chosen discount rules are stored for an ordinary creation that has the rule port
    // (the web IntakeService, and the historical replay with the device port; recordDiscountFacts:false only turns the
    // 056 facts off). A product group creation (group totals written after the items) and a creation without the rule
    // port refuse them before anything is written.
    const discountRulePort = this.deliveryOptions.discountRules;
    if (parsed.discountRuleIds !== undefined && (execution !== undefined || discountRulePort === undefined)) {
      throw new IntakeServiceError("DISCOUNT_RULES_UNSUPPORTED_HERE", execution !== undefined
        ? "세트 상품 접수에는 아직 할인 규칙을 적용할 수 없습니다. 할인 규칙을 빼고 접수해 주세요."
        : "이 접수 경로에서는 할인 규칙을 적용할 수 없습니다. 할인 규칙을 빼고 접수해 주세요.", 409);
    }
    try {
      const deliveryPreparation = this.deliveryOptions.prepared ?? (readSchedule === undefined ? undefined
        : await prepareIntakeDelivery(
          this.database, storeId, idempotencyKey, parsed, [createScope],
          readSchedule,
        ));
      // The OrderHub recheck of a selected pickup source runs before the store lock (never inside the transaction).
      // An already reserved create key is an exact replay: it is answered inside the lock without any provider read.
      // A submit caller already holds its outer store lock here, so it passes the result it verified before that lock.
      const pickupPreverification = parsed.orderHubPickupSource === undefined ? undefined
        : this.deliveryOptions.pickupPreverification !== undefined ? this.deliveryOptions.pickupPreverification
        : (await this.database.query(`SELECT 1 FROM api_idempotency_keys
          WHERE store_id=$1::uuid AND idempotency_key=$2 AND scope=$3 LIMIT 1`, [storeId, idempotencyKey, createScope])).rows.length
        ? undefined : await pickupDelivery!.preverifyPickupSource(this.database, storeId, parsed);
      return await this.database.transaction(async (transaction) => {
        const storeLock = await transaction.query<{ id: string }>(
          "SELECT id FROM stores WHERE id = $1 FOR UPDATE",
          [storeId],
        );
        if (!storeLock.rows[0]) {
          throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
        }
        // D③-1: the per-store tag lock every tag writer takes before its recent-overlap check, right after the store lock.
        await lockStoreTagAssignments(transaction, storeId);
        const otherVersion = await transaction.query(`SELECT id FROM api_idempotency_keys
          WHERE store_id=$1::uuid AND idempotency_key=$2 AND scope=ANY($3::text[]) LIMIT 1`,
        [storeId, idempotencyKey, execution ? ["intake.create.v1", "intake.submit.v1"] : ["intake.create.products.v2", "intake.submit.products.v2"]]);
        if (otherVersion.rows.length) throw new IntakeServiceError("IDEMPOTENCY_KEY_REUSED", "다른 접수 형식으로 보존된 요청 번호입니다. 처음 보낸 저장 요청의 결과를 확인해 주세요.", 409);
        const reservation = await reserveIdempotencyKey({
          queryable: transaction,
          storeId,
          scope: createScope,
          key: idempotencyKey,
          hash,
          resourceId: intakeId,
          originalId: original?.createId,
        });
        if (reservation.replayed) {
          const existing = await findSummary(transaction, storeId, reservation.resourceId);
          if (!existing) {
            throw new IntakeServiceError("IDEMPOTENCY_RECORD_BROKEN", "기존 접수 기록을 찾을 수 없습니다.", 500);
          }
          return { intake: existing, replayed: true };
        }

        // Exact create-key recovery above wins even if the source later changes.
        // Manual OrderHub orders retain their existing one-to-many intake contract.
        const pickupBinding = parsed.orderHubPickupSource === undefined ? null
          : await pickupDelivery!.checkPickupSource(transaction, storeId, parsed, pickupPreverification);

        const deliveryPlan = checkedIntakeDeliveryPlan(deliveryPreparation, storeId, idempotencyKey, execution?.deliveryInputSha256 ?? inputHash, parsed);

        if (!parsed.customer.id) {
          const candidates = await findCustomerIdentityCandidates(
            transaction,
            storeId,
            parsed.customer,
            { lockRows: true },
          );
          if (candidates.length > 0) {
            throwCustomerIdentityReview(
              candidates,
              "같은 이름과 전체 연락처의 기존 고객이 있습니다. 기존 고객을 선택해 다시 접수해 주세요.",
            );
          }
        }

        const resolvedTagLabels = await resolveTagLabels(transaction, storeId, parsed);
        // D③-1: a number may repeat; one overlapping a recent tag of the same (or an unknown) color needs confirmation.
        const tagColorCodes = resolvedTagLabels.map((_, index) => this.deliveryOptions.tagColorCodes?.[index] ?? null);
        const tagSchema = await checkNewTagAssignments(transaction, storeId,
          resolvedTagLabels.map((tagLabel, index) => ({ tagLabel, colorCode: tagColorCodes[index] })), parsed.confirmedTagOverlapIds);
        // Contract 2: each chosen rule's latest revision, read once here (ACTIVE only, else 409 DISCOUNT_RULE_NOT_ACTIVE).
        const chosenDiscountRules = parsed.discountRuleIds === undefined ? undefined
          : await discountRulePort!.readChosenRules(transaction, storeId, parsed.discountRuleIds);
        const pricing = await resolveIntakePricing(transaction, storeId, parsed, undefined, {
          ...(execution ? { forceBaseProcessItemIndices: execution.forceBaseProcessItemIndices } : {}),
          ...(this.deliveryOptions.initializeMethods === false ? { initializeMethods: false } : {}),
          ...(chosenDiscountRules ? { chosenDiscountRules } : {}),
        });
        const discountRuleEvidence = pricing.discountRules === undefined ? undefined
          : discountRulePort!.buildEvidence(pricing, pricing.discountRules);
        // New-intake-only choice: all item/process expectations were checked
        // above. Never feed the override into shared ADD_ITEMS/process pricing.
        pricing.items = pricing.items.map((item) => {
          const baseTiming = parsed.paymentTimingOverride ?? item.input.paymentTimingOverride ?? item.paymentTiming;
          return {
            ...item,
            paymentTiming: baseTiming,
            ...(item.processLines ? { processLines: item.processLines.map((line) => ({
              ...line,
              paymentTiming: line.role === "BASE" ? baseTiming
                : parsed.paymentTimingOverride
                  ?? item.input.additionalProcesses?.[line.lineSeq - 2]?.paymentTimingOverride
                  ?? line.paymentTiming,
            })) } : {}),
          };
        });
        const customerId = parsed.customer.id ?? original?.customerId ?? randomUUID();
        const now = original ? new Date(original.createdAt) : new Date();
        const addressSnapshot = {
          ...(parsed.customer.address ? { address: parsed.customer.address } : {}),
          ...(parsed.customer.memo ? { memo: parsed.customer.memo } : {}),
        };
        if (parsed.customer.id) {
          await assertCustomerSnapshotIdentityAllowed(
            transaction,
            storeId,
            parsed.customer.id,
            parsed.customer,
          );
        } else {
          await transaction.query(
            `INSERT INTO customers (id, store_id, name, phone_normalized, address_snapshot)
             VALUES ($1, $2, $3, $4, $5::jsonb)`,
            [
              customerId,
              storeId,
              parsed.customer.name,
              normalizeCustomerFullPhone(parsed.customer.phone),
              JSON.stringify(addressSnapshot),
            ],
          );
        }
        await transaction.query(
          `INSERT INTO laundry_intakes (
             id, store_id, customer_id, intake_no, source, source_order_id,
             customer_name_snapshot, customer_phone_snapshot,
             customer_address_snapshot, customer_memo_snapshot,
             expected_delivery_date, price_catalog_version_id, subtotal_won,
             discount_basis_points, discount_won, service_fee_won, total_won,
             pricing_complete, pricing_has_starting_price${parsed.outboundHandoffMethod === undefined ? "" : ", outbound_handoff_method"}${deliveryPlan === undefined ? "" : ", delivery_plan_snapshot"}
             ${original ? ", created_at" : ""}
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             $11, $12, $13, $14, $15, $16, $17, $18, $19${parsed.outboundHandoffMethod === undefined ? "" : ", $20::outbound_handoff_method"}${deliveryPlan === undefined ? "" : ", $21::jsonb"}
             ${original ? ", $" + (20 + Number(parsed.outboundHandoffMethod !== undefined) + Number(deliveryPlan !== undefined)) + "::timestamptz" : ""}
           )`,
          [
            intakeId,
            storeId,
            customerId,
            makeIntakeNo(now, intakeId),
            parsed.source,
            parsed.sourceOrderId ?? null,
            parsed.customer.name,
            normalizeCustomerFullPhone(parsed.customer.phone),
            parsed.customer.address ?? null,
            parsed.customer.memo ?? null,
            parsed.expectedDeliveryDate ?? null,
            pricing.catalogVersionId,
            pricing.subtotalWon,
            pricing.discountBasisPoints,
            pricing.discountWon,
            pricing.serviceFeeWon,
            pricing.totalWon,
            pricing.pricingComplete,
            pricing.hasStartingPriceItems,
            ...(parsed.outboundHandoffMethod === undefined ? [] : [parsed.outboundHandoffMethod]),
            ...(deliveryPlan === undefined ? [] : [JSON.stringify(deliveryPlan)]),
            ...(original ? [original.createdAt] : []),
          ],
        );
        // S5 U5: the intake's creation head, after the intake row (its key is not deferrable) and before the first item.
        // The V2 group totals written later in this transaction use the same head; confirm leaves the price tuple alone.
        const headWritten = await recordPriceOperationHead(transaction, {
          storeId, intakeId, customerId, kind: "INTAKE_CREATE", operationKey: `intake.create:${intakeId}`,
          beforeVersion: null, afterVersion: null,
        });
        // Rule discounts are never priced without their storage (an epoch 1 schema has no head).
        if (discountRuleEvidence !== undefined && !headWritten) {
          throw new IntakeServiceError("DISCOUNT_RULES_NOT_READY", "할인 규칙 저장 구조가 준비되지 않았습니다. 할인 규칙 없이 접수하거나 관리자에게 확인해 주세요.", 503);
        }

        // e2-0016 (세탁물 시트): each garment keeps its intake method, the intake's source.
        // A database without the step (no intake_channel column) saves the garment as before.
        const writesIntakeChannel = await hasLaundryItemIntakeChannel(transaction);
        const itemIds: string[] = [];
        for (const [index, pricedItem] of pricing.items.entries()) {
          const { input: item, catalog } = pricedItem;
          const processLines = pricedItem.processLines;
          const baseProcess = processLines?.[0];
          const processBaseWon = processLines
            ? (processLines.every((line) => line.basePriceWon !== null)
              ? processLines.reduce((sum, line) => sum + (line.basePriceWon ?? 0), 0) : null)
            : undefined;
          const processSurchargeWon = processLines
            ? (processLines.every((line) => line.surchargeWon !== null)
              ? processLines.reduce((sum, line) => sum + (line.surchargeWon ?? 0), 0) : null)
            : undefined;
          const originalItem = original?.items[index];
          const itemId = originalItem?.id ?? randomUUID();
          itemIds.push(itemId);
          const attributes = item.attributeSelections === undefined ? undefined
            : await resolveItemOptionSnapshots(transaction, storeId, item.attributeSelections);
          // Optional trailing columns. A single-process item priced with a method rate keeps that rate on the item
          // (e2-0015); a multi-process item keeps it on each process line instead.
          const itemPriceRatePercent = processLines ? null : pricedItem.methodPriceRatePercent ?? null;
          const optionalColumns: string[] = [];
          const optionalValues: string[] = [];
          const optionalParameters: unknown[] = [];
          if (attributes !== undefined) {
            optionalParameters.push(JSON.stringify(attributes));
            optionalColumns.push("attribute_snapshot");
            optionalValues.push(`$${20 + optionalParameters.length}::jsonb`);
          }
          if (itemPriceRatePercent !== null) {
            optionalParameters.push(itemPriceRatePercent);
            optionalColumns.push("method_price_rate_percent_snapshot");
            optionalValues.push(`$${20 + optionalParameters.length}`);
          }
          if (writesIntakeChannel) {
            optionalParameters.push(parsed.source);
            optionalColumns.push("intake_channel");
            optionalValues.push(`$${20 + optionalParameters.length}::intake_source`);
          }
          await transaction.query(
            `INSERT INTO laundry_items (
               id, store_id, intake_id, item_seq, item_name, treatment,
               color_or_features, catalog_item_id, laundry_method_id,
               pricing_override_won_snapshot, pricing_override_source,
               catalog_item_name_snapshot,
               base_price_won_snapshot, surcharge_won_snapshot,
               list_price_won_snapshot, discount_won_snapshot,
               final_price_won_snapshot, price_status_snapshot,
               price_is_starting_snapshot, payment_timing_snapshot${optionalColumns.map((column) => `, ${column}`).join("")}
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20${optionalValues.map((value) => `, ${value}`).join("")}
             )`,
            [
              itemId,
              storeId,
              intakeId,
              index + 1,
              pricedItem.itemName,
              pricedItem.method?.name ?? item.treatment ?? null,
              item.colorOrFeatures ?? null,
              catalog?.id ?? null,
              pricedItem.method?.id ?? null,
              pricedItem.overrideSource ? (baseProcess?.listPriceWon ?? pricedItem.effectiveListPriceWon) : null,
              pricedItem.overrideSource,
              catalog?.itemName ?? null,
              processLines ? processBaseWon : pricedItem.overrideSource ? 0 : catalog?.basePriceWon ?? null,
              processLines ? processSurchargeWon : pricedItem.overrideSource ? 0 : catalog?.surchargeWon ?? null,
              pricedItem.effectiveListPriceWon,
              pricedItem.discountWon,
              pricedItem.finalPriceWon,
              processLines ? "MULTI_PROCESS" : pricedItem.overrideSource === "METHOD" ? "METHOD_PRICE" : pricedItem.overrideSource === "MANUAL" ? "MANUAL_PRICE" : catalog?.priceStatus ?? null,
              processLines ? processLines.some((line) => line.isStartingPrice) : pricedItem.overrideSource ? false : catalog?.isStartingPrice ?? null,
              pricedItem.paymentTiming,
              ...optionalParameters,
            ],
          );
          if (processLines) await insertIntakeProcessLines(transaction, storeId, intakeId, itemId, processLines);
          const tagLabel = resolvedTagLabels[index];
          try {
            await transaction.query(
              `INSERT INTO tag_assignments (id, store_id, laundry_item_id, tag_label, assigned_at${tagSchema.colorColumn ? ", color_code" : ""})
               VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz,now())${tagSchema.colorColumn ? ", $6" : ""})`,
              [originalItem?.tagId ?? randomUUID(), storeId, itemId, tagLabel, originalItem?.assignedAt ?? null,
                ...(tagSchema.colorColumn ? [tagColorCodes[index]] : [])],
            );
          } catch (error) {
            throw tagWriteConflictError(error) ?? error;
          }
        }

        // V2 binds group snapshots and their aggregate before the creation
        // event or confirmation is visible. A failure rolls back every item/tag.
        if (execution) await execution.afterItemsSaved(transaction, intakeId, pricing);
        // Contract 2 (S5 U5): applications, line evidence and shares under the INTAKE_CREATE head, compared at commit.
        if (discountRuleEvidence !== undefined) await discountRulePort!.recordEvidence(transaction, storeId, intakeId, discountRuleEvidence);

        await transaction.query(
          `INSERT INTO status_events (
             id, store_id, intake_id, event_type, idempotency_key, after_state, actor_role
           ) VALUES ($1, $2, $3, 'INTAKE_CREATED', $4, $5::jsonb, 'LOCAL_API')`,
          [
            randomUUID(),
            storeId,
            intakeId,
            `${createScope}:${idempotencyKey}`,
            JSON.stringify({
              intakeState: "DRAFT",
              itemCount: parsed.items.length,
              tagLabels: resolvedTagLabels,
              // D③-2: only when [그래도 쓰기] passed an overlap; otherwise this event keeps its exact bytes.
              ...tagOverlapConfirmationAudit(tagSchema.confirmedOverlaps),
              ...(pricing.items.some((item) => item.processLines) ? {
                processLineCount: pricing.items.reduce((count, item) => count + (item.processLines?.length ?? 0), 0),
              } : {}),
              ...(parsed.customer.confirmedNoPhone === true ? { confirmedNoPhone: true } : {}),
              ...(parsed.outboundHandoffMethod === undefined ? {} : { outboundHandoffMethod: parsed.outboundHandoffMethod }),
              ...(deliveryPlan === undefined ? {} : { deliveryPlan }),
              pricing: {
                subtotalWon: pricing.subtotalWon,
                discountWon: pricing.discountWon,
                serviceFeeWon: pricing.serviceFeeWon,
                totalWon: pricing.totalWon,
                complete: pricing.pricingComplete,
                hasStartingPriceItems: pricing.hasStartingPriceItems,
              },
            }),
          ],
        );

        // Goal 3 (migration 056): the discount kind and, for a percent coupon, each item's 쿠폰 적용 제외 as priced,
        // in this creation transaction after INTAKE_CREATED (the 056 guard refuses any later write).
        if (this.deliveryOptions.recordDiscountFacts !== false && await intakeDiscountFactsReady(transaction)) {
          const kind = intakeDiscountKind(parsed, pricing.discountBasisPoints);
          await recordIntakeDiscountFact(transaction, storeId, intakeId, kind, pricing.discountBasisPoints, "NATIVE_CREATE");
          if (kind === "PERCENT_COUPON") {
            for (const [index, itemId] of itemIds.entries()) {
              await recordItemDiscountFact(transaction, storeId, intakeId, itemId, pricing.items[index].catalog?.id ?? null,
                pricing.couponExcludedItemIndices.includes(index), "CREATE");
            }
          }
        }

        if (pickupBinding) await pickupDelivery!.recordPickupBinding(transaction, storeId, intakeId, pickupBinding);
        await this.deliveryOptions.localOriginal?.create(transaction, storeId, intakeId, parsed, createScope);
        const summary = await findSummary(transaction, storeId, intakeId);
        if (!summary) throw new IntakeServiceError("INTAKE_CREATE_FAILED", "생성한 접수를 찾을 수 없습니다.", 500);
        return { intake: summary, replayed: false };
      });
    } catch (error) {
      if (error instanceof IntakeServiceError) throw error;
      throw tagWriteConflictError(error) ?? error;
    }
  }

  async get(storeId: string, intakeId: string): Promise<IntakeDetail> {
    const detail = await this.database.transaction((transaction) => findDetail(transaction, storeId, intakeId));
    if (!detail) throw new IntakeServiceError("INTAKE_NOT_FOUND", "접수를 찾을 수 없습니다.", 404);
    return detail;
  }

  async confirm(storeId: string, intakeId: string, idempotencyKey: string): Promise<{
    intake: IntakeSummary;
    replayed: boolean;
  }> {
    const hash = requestHash({ intakeId });
    const original = this.deliveryOptions.verifiedOriginal;
    if (original && original.intakeId !== intakeId) throw new Error("INVALID_VERIFIED_INTAKE");
    return this.database.transaction(async (transaction) => {
      const reservation = await reserveIdempotencyKey({
        queryable: transaction,
        storeId,
        scope: CONFIRM_SCOPE,
        key: idempotencyKey,
        hash,
        resourceId: intakeId,
        originalId: original?.confirmId,
      });
      if (reservation.resourceId !== intakeId) {
        throw new IntakeServiceError(
          "IDEMPOTENCY_KEY_REUSED",
          "같은 Idempotency-Key를 다른 접수에 다시 사용할 수 없습니다.",
          409,
        );
      }
      if (reservation.replayed) {
        const existing = await findSummary(transaction, storeId, intakeId);
        if (!existing) throw new IntakeServiceError("INTAKE_NOT_FOUND", "접수를 찾을 수 없습니다.", 404);
        return { intake: existing, replayed: true };
      }

      const lockedIntake = await transaction.query<{
        intake_state: "DRAFT" | "CONFIRMED" | "CANCELLED";
      }>(
        `SELECT intake_state
         FROM laundry_intakes
         WHERE store_id = $1 AND id = $2
         FOR UPDATE`,
        [storeId, intakeId],
      );
      const current = lockedIntake.rows[0];
      if (!current) throw new IntakeServiceError("INTAKE_NOT_FOUND", "접수를 찾을 수 없습니다.", 404);
      if (current.intake_state === "CANCELLED") {
        throw new IntakeServiceError("INTAKE_CANCELLED", "취소된 접수는 확정할 수 없습니다.", 409);
      }
      if (current.intake_state === "DRAFT") {
        const counts = await transaction.query<{
          item_count: number | string;
          active_tag_count: number | string;
        }>(
          `SELECT
             COUNT(item.id)::integer AS item_count,
             COUNT(tag.id)::integer AS active_tag_count
           FROM laundry_items item
           LEFT JOIN tag_assignments tag
             ON tag.store_id = item.store_id
            AND tag.laundry_item_id = item.id
            AND tag.released_at IS NULL
           WHERE item.store_id = $1 AND item.intake_id = $2 AND item.cancelled_at IS NULL`,
          [storeId, intakeId],
        );
        const itemCount = Number(counts.rows[0]?.item_count ?? 0);
        if (itemCount === 0 || Number(counts.rows[0]?.active_tag_count ?? 0) !== itemCount) {
          throw new IntakeServiceError(
            "INTAKE_TAGS_INCOMPLETE",
            "모든 품목에 활성 종이 태그가 하나씩 있어야 접수를 확정할 수 있습니다.",
            409,
          );
        }
        await transaction.query(
          `UPDATE laundry_intakes
           SET intake_state = 'CONFIRMED', work_state = 'READY', confirmed_at = COALESCE($3::timestamptz,now()), updated_at = COALESCE($3::timestamptz,now()), version = version + 1
           WHERE store_id = $1 AND id = $2`,
          [storeId, intakeId,original?.confirmedAt ?? null],
        );
        await transaction.query(
          `UPDATE laundry_items
           SET work_state = 'READY', updated_at = COALESCE($3::timestamptz,now())
           WHERE store_id = $1 AND intake_id = $2 AND cancelled_at IS NULL`,
          [storeId, intakeId,original?.confirmedAt ?? null],
        );
        await transaction.query(
          `INSERT INTO status_events (
             id, store_id, intake_id, event_type, idempotency_key, before_state, after_state, actor_role
           ) VALUES ($1, $2, $3, 'INTAKE_CONFIRMED', $4, $5::jsonb, $6::jsonb, 'LOCAL_API')`,
          [
            randomUUID(),
            storeId,
            intakeId,
            `${CONFIRM_SCOPE}:${idempotencyKey}`,
            JSON.stringify({ intakeState: "DRAFT", workState: "NOT_INSPECTED" }),
            JSON.stringify({ intakeState: "CONFIRMED", workState: "READY" }),
          ],
        );
        await this.deliveryOptions.localOriginal?.confirm(transaction, storeId, intakeId);
      }

      const summary = await findSummary(transaction, storeId, intakeId);
      if (!summary) throw new IntakeServiceError("INTAKE_NOT_FOUND", "접수를 찾을 수 없습니다.", 404);
      return { intake: summary, replayed: false };
    });
  }
}
