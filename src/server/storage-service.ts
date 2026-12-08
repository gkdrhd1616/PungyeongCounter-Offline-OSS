// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { assertItemsOutsideLocker, lockerReadJoin } from "./locker-handoff-service";
import { createHash, randomUUID } from "node:crypto";

import {
  assignStorageItemsSchema,
  createStorageLocationSchema,
  updateStorageLocationSchema,
  type UpdateStorageLocationInput,
  type AssignStorageItemsInput,
  type CreateStorageLocationInput,
  type ListStorageLocationsQuery,
  type SearchStorageItemsQuery,
  type StorageAssignmentResult,
  type StorageItem,
  type StorageLocation,
} from "@/domain/storage-contracts";
import {
  COMPLETION_PROCESS_LINES_SQL,
  type CompletionWorkDetailsRow,
} from "@/server/completion-work-details";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import {
  itemListPhysicalTagColumnSql,
  itemListPriceColumnsSql,
  readItemListCapabilities,
  readItemListPhysicalTagColor,
  readItemListSnapshot,
  readItemListPriceFacts,
  readItemListWorkDetails,
  type ItemListPhysicalTagRow,
  type ItemListPriceRow,
} from "@/server/item-list-display";
import { buildOperationalItemSearchCondition } from "@/server/operational-item-search";

const CREATE_LOCATION_SCOPE = "storage-locations.create.v1";
const UPDATE_LOCATION_SCOPE = "storage-locations.active.v1";
const ASSIGN_STORAGE_SCOPE = "storage-assignments.assign.v1";

type LocationRow = {
  id: string;
  code: string;
  label: string;
  kind: string;
  capacity: number | string | null;
  occupied_count: number | string;
  is_active: boolean;
  version: number | string;
};

type StorageItemRow = CompletionWorkDetailsRow & ItemListPriceRow & ItemListPhysicalTagRow & {
  intake_created_at: Date | string;
  item_id: string;
  intake_id: string;
  intake_no: string;
  customer_id: string;
  customer_name: string;
  customer_phone: string | null;
  tag_label: string | null;
  tag_assignment_id: string | null;
  item_name: string;
  treatment: string | null;
  completed_at: Date | string;
  expected_delivery_date: string | null;
  intake_hold_state: StorageItem["intakeHoldState"];
  item_hold_state: StorageItem["itemHoldState"];
  storage_location_id: string | null;
  storage_revision: number | string;
  stored_at: Date | string | null;
  location_code: string | null;
  location_label: string | null;
  location_kind: string | null;
};

type LockedItemRow = {
  item_id: string;
  intake_id: string;
  intake_state: "DRAFT" | "CONFIRMED" | "CANCELLED";
  intake_cancelled_at: Date | string | null;
  item_work_state: "NOT_INSPECTED" | "READY" | "IN_PROCESS" | "COMPLETED";
  item_completed_at: Date | string | null;
  item_cancelled_at: Date | string | null;
  item_shipped_at: Date | string | null;
  storage_location_id: string | null;
  storage_revision: number | string;
  tag_assignment_id: string | null;
  has_tag_replacement: boolean;
};

type LockedLocationRow = {
  id: string;
  code: string;
  label: string;
  kind: string;
  capacity: number | string | null;
  is_active: boolean;
  version: number | string;
};

type IdempotencyRow = {
  request_sha256: string;
  response_body: unknown;
};

function toDateTime(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function requestHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function storageEventKey(idempotencyKey: string, itemId: string): string {
  return `sha256:${requestHash({ scope: ASSIGN_STORAGE_SCOPE, idempotencyKey, itemId })}`;
}

function parseStoredResult<Result>(value: unknown, message: string): Result {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      parsed = null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new IntakeServiceError("IDEMPOTENCY_RECORD_BROKEN", message, 500);
  }
  return parsed as Result;
}

async function reserveIdempotency<Result>(input: {
  transaction: QueryExecutor;
  storeId: string;
  scope: string;
  idempotencyKey: string;
  hash: string;
  resourceType: string;
  resourceId: string;
  brokenMessage: string;
}): Promise<{ replayed: false } | { replayed: true; result: Result }> {
  const inserted = await input.transaction.query<{ id: string }>(
    `INSERT INTO api_idempotency_keys (
       id, store_id, scope, idempotency_key, request_sha256, resource_type, resource_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (store_id, scope, idempotency_key) DO NOTHING
     RETURNING id`,
    [
      randomUUID(),
      input.storeId,
      input.scope,
      input.idempotencyKey,
      input.hash,
      input.resourceType,
      input.resourceId,
    ],
  );
  if (inserted.rows[0]) return { replayed: false };

  const existing = await input.transaction.query<IdempotencyRow>(
    `SELECT request_sha256, response_body
       FROM api_idempotency_keys
      WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
    [input.storeId, input.scope, input.idempotencyKey],
  );
  const record = existing.rows[0];
  if (!record || record.request_sha256 !== input.hash) {
    throw new IntakeServiceError(
      "IDEMPOTENCY_KEY_REUSED",
      "같은 Idempotency-Key를 다른 보관 요청에 다시 사용할 수 없습니다.",
      409,
    );
  }
  return {
    replayed: true,
    result: parseStoredResult<Result>(record.response_body, input.brokenMessage),
  };
}

function toStorageLocation(row: LocationRow): StorageLocation {
  const capacity = row.capacity === null ? null : Number(row.capacity);
  const occupiedCount = Number(row.occupied_count);
  return {
    id: row.id,
    code: row.code,
    label: row.label,
    kind: row.kind,
    capacity,
    occupiedCount,
    availableCount: capacity === null ? null : Math.max(0, capacity - occupiedCount),
    isActive: row.is_active,
    version: Number(row.version),
  };
}

async function findLocation(
  queryable: QueryExecutor,
  storeId: string,
  locationId: string,
): Promise<StorageLocation | null> {
  const result = await queryable.query<LocationRow>(
    `SELECT
       location.id,
       location.code,
       location.label,
       location.kind,
       location.capacity,
       location.is_active,
       location.version,
       COUNT(item.id)::integer AS occupied_count
     FROM storage_locations location
     LEFT JOIN laundry_items item
       ON item.store_id = location.store_id
      AND item.storage_location_id = location.id
     WHERE location.store_id = $1 AND location.id = $2
     GROUP BY location.id`,
    [storeId, locationId],
  );
  return result.rows[0] ? toStorageLocation(result.rows[0]) : null;
}

export class StorageService {
  constructor(private readonly database: LaundryDatabase) {}

  async listLocations(
    storeId: string,
    input: ListStorageLocationsQuery = {},
  ): Promise<StorageLocation[]> {
    const includeInactive = input.includeInactive === "true";
    const result = await this.database.query<LocationRow>(
      `SELECT
         location.id,
         location.code,
         location.label,
         location.kind,
         location.capacity,
         location.is_active,
         location.version,
         COUNT(item.id)::integer AS occupied_count
       FROM storage_locations location
       LEFT JOIN laundry_items item
         ON item.store_id = location.store_id
        AND item.storage_location_id = location.id
       WHERE location.store_id = $1
         AND ($2::boolean OR location.is_active)
       GROUP BY location.id
       ORDER BY upper(location.code), location.code, location.id`,
      [storeId, includeInactive],
    );
    return result.rows.map(toStorageLocation);
  }

  async createLocation(
    storeId: string,
    input: CreateStorageLocationInput,
    idempotencyKey: string,
  ): Promise<{ location: StorageLocation; replayed: boolean }> {
    const parsed = createStorageLocationSchema.parse(input);
    const hash = requestHash(parsed);
    const locationId = randomUUID();

    return this.database.transaction(async (transaction) => {
      const storeLock = await transaction.query<{ id: string }>(
        "SELECT id FROM stores WHERE id = $1 FOR UPDATE",
        [storeId],
      );
      if (!storeLock.rows[0]) {
        throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
      }

      const reservation = await reserveIdempotency<StorageLocation>({
        transaction,
        storeId,
        scope: CREATE_LOCATION_SCOPE,
        idempotencyKey,
        hash,
        resourceType: "storage_location",
        resourceId: locationId,
        brokenMessage: "기존 보관 위치 생성 결과를 찾을 수 없습니다.",
      });
      if (reservation.replayed) return { location: reservation.result, replayed: true };

      const duplicate = await transaction.query<{ id: string }>(
        `SELECT id
           FROM storage_locations
          WHERE store_id = $1 AND upper(btrim(code)) = upper(btrim($2))
          FOR UPDATE`,
        [storeId, parsed.code],
      );
      if (duplicate.rows[0]) {
        throw new IntakeServiceError(
          "STORAGE_LOCATION_CODE_EXISTS",
          "이미 사용 중인 보관 위치 코드입니다.",
          409,
        );
      }

      await transaction.query(
        `INSERT INTO storage_locations (
           id, store_id, code, label, kind, capacity
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [locationId, storeId, parsed.code, parsed.label, parsed.kind, parsed.capacity],
      );
      const location = await findLocation(transaction, storeId, locationId);
      if (!location) {
        throw new IntakeServiceError(
          "STORAGE_LOCATION_NOT_FOUND",
          "생성한 보관 위치를 찾을 수 없습니다.",
          500,
        );
      }
      await transaction.query(
        `UPDATE api_idempotency_keys
            SET response_body = $4::jsonb
          WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
        [storeId, CREATE_LOCATION_SCOPE, idempotencyKey, JSON.stringify(location)],
      );
      return { location, replayed: false };
    });
  }

  async updateLocation(
    storeId: string,
    locationId: string,
    input: UpdateStorageLocationInput,
    idempotencyKey: string,
  ): Promise<{ location: StorageLocation; replayed: boolean }> {
    const parsed = updateStorageLocationSchema.parse(input);
    return this.database.transaction(async (transaction) => {
      // Same lock order as assignment/completion: an occupied place cannot
      // disappear between checking its count and assigning a garment to it.
      const store = await transaction.query<{ id: string }>(
        "SELECT id FROM stores WHERE id = $1 FOR UPDATE", [storeId],
      );
      if (!store.rows[0]) throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
      const reservation = await reserveIdempotency<{ before: StorageLocation; location: StorageLocation }>({
        transaction, storeId, scope: UPDATE_LOCATION_SCOPE, idempotencyKey,
        hash: requestHash({ locationId, ...parsed }), resourceType: "storage_location", resourceId: locationId,
        brokenMessage: "보관 장소 변경 결과를 찾을 수 없습니다.",
      });
      if (reservation.replayed) return { location: reservation.result.location, replayed: true };
      await transaction.query("SELECT id FROM storage_locations WHERE store_id = $1 AND id = $2 FOR UPDATE", [storeId, locationId]);
      const before = await findLocation(transaction, storeId, locationId);
      if (!before) throw new IntakeServiceError("STORAGE_LOCATION_NOT_FOUND", "보관 장소를 찾을 수 없습니다.", 404);
      if (before.version !== parsed.expectedVersion) {
        throw new IntakeServiceError("STORAGE_LOCATION_VERSION_STALE", "보관 장소가 변경됐습니다. 최신 목록을 확인해 다시 선택해 주세요.", 409);
      }
      if ("isActive" in parsed) {
        if (!parsed.isActive && before.occupiedCount > 0) {
          throw new IntakeServiceError("STORAGE_LOCATION_OCCUPIED", `보관 중인 ${before.occupiedCount}점을 다른 장소로 옮긴 후 삭제해 주세요.`, 409);
        }
        if (before.isActive !== parsed.isActive) {
          await transaction.query(
            "UPDATE storage_locations SET is_active = $3, version = version + 1, updated_at = now() WHERE store_id = $1 AND id = $2",
            [storeId, locationId, parsed.isActive],
          );
        }
      } else {
        if (!before.isActive) {
          throw new IntakeServiceError("STORAGE_LOCATION_INACTIVE", "삭제한 보관 장소는 먼저 복원한 후 수정해 주세요.", 409);
        }
        // findLocation counted the current store-owned garments after taking
        // the store/location locks also used by assignment. Never trust a UI count.
        if (parsed.capacity !== null && parsed.capacity < before.occupiedCount) {
          throw new IntakeServiceError("STORAGE_LOCATION_CAPACITY_BELOW_OCCUPANCY", `현재 보관 중인 ${before.occupiedCount}점보다 용량을 작게 설정할 수 없습니다.`, 409);
        }
        if (before.label !== parsed.label || before.kind !== parsed.kind || before.capacity !== parsed.capacity) {
          await transaction.query(
            "UPDATE storage_locations SET label = $3, kind = $4, capacity = $5, version = version + 1, updated_at = now() WHERE store_id = $1 AND id = $2",
            [storeId, locationId, parsed.label, parsed.kind, parsed.capacity],
          );
        }
      }
      const location = (await findLocation(transaction, storeId, locationId))!;
      // Retain each command's before/after evidence, including no-ops. Existing
      // location and garment history is never deleted or rewritten.
      await transaction.query(
        "UPDATE api_idempotency_keys SET response_body = $4::jsonb WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3",
        [storeId, UPDATE_LOCATION_SCOPE, idempotencyKey, JSON.stringify({ before, location })],
      );
      return { location, replayed: false };
    });
  }

  async searchItems(
    storeId: string,
    input: SearchStorageItemsQuery = {},
  ): Promise<StorageItem[]> {
    const parameters: unknown[] = [storeId];
    const state = input.state ?? "ALL";
    let stateCondition = "";
    if (state === "UNLOCATED") stateCondition = "AND item.storage_location_id IS NULL";
    if (state === "STORED") stateCondition = "AND item.storage_location_id IS NOT NULL";

    const search = buildOperationalItemSearchCondition(input.query, parameters.length, true);
    parameters.push(...search.parameters);
    // Display-only columns. Older schemas keep the base read without inventing records.
    const capabilities = await readItemListCapabilities(this.database);
    const lockerJoin = await lockerReadJoin(this.database);

    const { result, payments } = await readItemListSnapshot(this.database, storeId, (reader) => reader.query<StorageItemRow>(
      `SELECT
         intake.created_at AS intake_created_at,
         item.color_or_features,
         to_jsonb(item)->'attribute_snapshot' AS attribute_snapshot,
         to_jsonb(item)->>'price_status_snapshot' AS price_status_snapshot,
         ${capabilities.processView ? COMPLETION_PROCESS_LINES_SQL : "'[]'::jsonb"} AS process_lines,
         ${itemListPriceColumnsSql(capabilities)},
         ${itemListPhysicalTagColumnSql(capabilities)},
         item.id AS item_id,
         intake.id AS intake_id,
         intake.intake_no,
         intake.customer_id AS customer_id,
         intake.customer_name_snapshot AS customer_name,
         intake.customer_phone_snapshot AS customer_phone,
         tag.tag_label,
         tag.id AS tag_assignment_id,
         item.item_name,
         item.treatment,
         item.completed_at,
         to_char(intake.expected_delivery_date, 'YYYY-MM-DD') AS expected_delivery_date,
         intake.hold_state AS intake_hold_state,
         item.hold_state AS item_hold_state,
         item.storage_location_id,
         item.storage_revision,
         item.stored_at,
         location.code AS location_code,
         location.label AS location_label,
         location.kind AS location_kind
       FROM laundry_items item
       JOIN laundry_intakes intake
         ON intake.id = item.intake_id AND intake.store_id = item.store_id
       LEFT JOIN storage_locations location
         ON location.id = item.storage_location_id AND location.store_id = item.store_id
       LEFT JOIN LATERAL (
         SELECT candidate.id, candidate.tag_label
           FROM tag_assignments candidate
          WHERE candidate.store_id = item.store_id
            AND candidate.laundry_item_id = item.id
            AND candidate.released_at IS NULL
          ORDER BY candidate.assigned_at DESC, candidate.id
          LIMIT 1
       ) tag ON true
       ${lockerJoin}
       WHERE item.store_id = $1
         AND locker.status IS NULL
         AND intake.intake_state = 'CONFIRMED'
         AND intake.cancelled_at IS NULL
         AND item.cancelled_at IS NULL
         AND item.work_state = 'COMPLETED'
         AND item.completed_at IS NOT NULL
         AND item.shipped_at IS NULL
         ${stateCondition}
         ${search.condition}
       ORDER BY
         CASE WHEN item.storage_location_id IS NULL THEN 0 ELSE 1 END,
         item.completed_at,
         intake.intake_no,
         item.item_seq,
         item.id`,
      parameters,
    ));
    return result.rows.map((row): StorageItem => {
      const intakePayment = payments.get(row.intake_id);
      const priceFacts = readItemListPriceFacts(row);
      const physicalTagColor = readItemListPhysicalTagColor(row);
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
        completedAt: new Date(row.completed_at).toISOString(),
        expectedDeliveryDate: row.expected_delivery_date,
        intakeHoldState: row.intake_hold_state,
        itemHoldState: row.item_hold_state,
        storageState: row.storage_location_id === null ? "UNLOCATED" : "STORED",
        storageRevision: Number(row.storage_revision),
        storedAt: toDateTime(row.stored_at),
        location: row.storage_location_id === null ? null : {
          id: row.storage_location_id,
          code: row.location_code as string,
          label: row.location_label as string,
          kind: row.location_kind as string,
        },
        intakeCreatedAt: new Date(row.intake_created_at).toISOString(),
        ...readItemListWorkDetails(row),
        ...(priceFacts ? { priceFacts } : {}),
        ...(intakePayment ? { intakePayment } : {}),
        ...(physicalTagColor ? { physicalTagColor } : {}),
      };
    });
  }

  async assign(
    storeId: string,
    input: AssignStorageItemsInput,
    idempotencyKey: string,
  ): Promise<{ assignment: StorageAssignmentResult; replayed: boolean }> {
    const parsed = assignStorageItemsSchema.parse(input);
    const canonicalItems = [...parsed.items].sort((left, right) => left.itemId.localeCompare(right.itemId));
    const hash = requestHash({ targetLocationId: parsed.targetLocationId, items: canonicalItems });

    return this.database.transaction(async (transaction) => {
      const storeLock = await transaction.query<{ id: string }>(
        "SELECT id FROM stores WHERE id = $1 FOR UPDATE",
        [storeId],
      );
      if (!storeLock.rows[0]) {
        throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
      }

      const reservation = await reserveIdempotency<StorageAssignmentResult>({
        transaction,
        storeId,
        scope: ASSIGN_STORAGE_SCOPE,
        idempotencyKey,
        hash,
        resourceType: "storage_assignment_batch",
        resourceId: randomUUID(),
        brokenMessage: "기존 보관 위치 배정 결과를 찾을 수 없습니다.",
      });
      if (reservation.replayed) return { assignment: reservation.result, replayed: true };

      const itemIds = canonicalItems.map((item) => item.itemId);
      await assertItemsOutsideLocker(transaction, storeId, itemIds);
      const lockedItems = await transaction.query<LockedItemRow>(
        `SELECT
           item.id AS item_id,
           intake.id AS intake_id,
           intake.intake_state,
           intake.cancelled_at AS intake_cancelled_at,
           item.work_state AS item_work_state,
           item.completed_at AS item_completed_at,
           item.cancelled_at AS item_cancelled_at,
           item.shipped_at AS item_shipped_at,
           item.storage_location_id,
           item.storage_revision,
           (SELECT tag.id FROM tag_assignments tag
             WHERE tag.store_id = item.store_id AND tag.laundry_item_id = item.id
               AND tag.released_at IS NULL) AS tag_assignment_id,
           EXISTS (
             SELECT 1 FROM status_events event
              WHERE event.store_id = item.store_id AND event.intake_id = intake.id
                AND event.laundry_item_id = item.id AND event.event_type = 'TAG_REPLACED'
           ) AS has_tag_replacement
         FROM laundry_items item
         JOIN laundry_intakes intake
           ON intake.id = item.intake_id AND intake.store_id = item.store_id
         WHERE item.store_id = $1 AND item.id = ANY($2::uuid[])
         ORDER BY item.id
         FOR UPDATE OF item, intake`,
        [storeId, itemIds],
      );
      if (lockedItems.rows.length !== itemIds.length) {
        throw new IntakeServiceError(
          "STORAGE_ITEMS_NOT_FOUND",
          "선택한 보관 품목을 찾을 수 없습니다.",
          404,
        );
      }
      if (lockedItems.rows.some((item) => (
        item.intake_state !== "CONFIRMED" || item.intake_cancelled_at !== null
      ))) {
        throw new IntakeServiceError(
          "STORAGE_INTAKE_NOT_CONFIRMED",
          "확정된 접수의 품목만 보관할 수 있습니다.",
          409,
        );
      }
      if (lockedItems.rows.some((item) => item.item_cancelled_at !== null)) {
        throw new IntakeServiceError(
          "STORAGE_ITEM_CANCELLED",
          "취소된 품목은 보관할 수 없습니다.",
          409,
        );
      }
      if (lockedItems.rows.some((item) => (
        item.item_work_state !== "COMPLETED" || item.item_completed_at === null
      ))) {
        throw new IntakeServiceError(
          "STORAGE_ITEM_NOT_COMPLETED",
          "완성 등록된 품목만 보관할 수 있습니다.",
          409,
        );
      }
      if (lockedItems.rows.some((item) => item.item_shipped_at !== null)) {
        throw new IntakeServiceError(
          "STORAGE_ITEM_ALREADY_SHIPPED",
          "이미 인도된 품목은 보관 위치를 바꿀 수 없습니다.",
          409,
        );
      }

      const expectedRevisionByItem = new Map(
        canonicalItems.map((item) => [item.itemId, item.expectedStorageRevision]),
      );
      const staleItem = lockedItems.rows.find((item) => (
        Number(item.storage_revision) !== expectedRevisionByItem.get(item.item_id)
      ));
      if (staleItem) {
        throw new IntakeServiceError(
          "STORAGE_REVISION_CONFLICT",
          "다른 화면에서 보관 위치가 변경되었습니다. 새로고침 후 다시 시도해 주세요.",
          409,
          {
            itemId: staleItem.item_id,
            currentStorageRevision: Number(staleItem.storage_revision),
          },
        );
      }

      // The shared store lock serializes this check with tag replacement. Keep
      // physical-location revisions independent of tag corrections.
      const expectedTagByItem = new Map(
        canonicalItems.map((item) => [item.itemId, item.expectedTagAssignmentId]),
      );
      for (const item of lockedItems.rows) {
        const expectedTagAssignmentId = expectedTagByItem.get(item.item_id);
        if (expectedTagAssignmentId === undefined) {
          if (item.has_tag_replacement) {
            throw new IntakeServiceError(
              "STORAGE_TAG_ASSIGNMENT_REQUIRED",
              "택이 교체된 품목입니다. 앱을 업데이트하고 목록을 새로고침한 뒤 다시 선택해 주세요.",
              409,
              { itemId: item.item_id },
            );
          }
        } else if (expectedTagAssignmentId !== item.tag_assignment_id) {
          throw new IntakeServiceError(
            "STORAGE_TAG_ASSIGNMENT_CONFLICT",
            "선택한 품목의 택이 변경되었습니다. 목록을 새로고침한 뒤 다시 선택해 주세요.",
            409,
            { itemId: item.item_id },
          );
        }
      }

      const locationIds = [...new Set([
        parsed.targetLocationId,
        ...lockedItems.rows.flatMap((item) => item.storage_location_id ? [item.storage_location_id] : []),
      ])].sort();
      const lockedLocations = await transaction.query<LockedLocationRow>(
        `SELECT id, code, label, kind, capacity, is_active, version
           FROM storage_locations
          WHERE store_id = $1 AND id = ANY($2::uuid[])
          ORDER BY id
          FOR UPDATE`,
        [storeId, locationIds],
      );
      const locationById = new Map(lockedLocations.rows.map((location) => [location.id, location]));
      const targetLocation = locationById.get(parsed.targetLocationId);
      if (!targetLocation) {
        throw new IntakeServiceError(
          "STORAGE_LOCATION_NOT_FOUND",
          "선택한 보관 위치를 찾을 수 없습니다.",
          404,
        );
      }
      if (!targetLocation.is_active) {
        throw new IntakeServiceError(
          "STORAGE_LOCATION_INACTIVE",
          "사용 중지된 보관 위치에는 품목을 배정할 수 없습니다.",
          409,
        );
      }
      const missingSource = lockedItems.rows.find((item) => (
        item.storage_location_id !== null && !locationById.has(item.storage_location_id)
      ));
      if (missingSource) {
        throw new IntakeServiceError(
          "STORAGE_SOURCE_LOCATION_NOT_FOUND",
          "현재 보관 위치 기록을 찾을 수 없습니다.",
          409,
        );
      }

      const changedItems = lockedItems.rows.filter((item) => (
        item.storage_location_id !== parsed.targetLocationId
      ));
      const occupied = await transaction.query<{ count: number | string }>(
        `SELECT COUNT(*)::integer AS count
           FROM laundry_items
          WHERE store_id = $1 AND storage_location_id = $2`,
        [storeId, parsed.targetLocationId],
      );
      const occupiedCount = Number(occupied.rows[0]?.count ?? 0);
      const capacity = targetLocation.capacity === null ? null : Number(targetLocation.capacity);
      if (capacity !== null && occupiedCount + changedItems.length > capacity) {
        throw new IntakeServiceError(
          "STORAGE_LOCATION_CAPACITY_EXCEEDED",
          "선택한 보관 위치의 남은 자리가 부족합니다. 목록을 새로고침해 주세요.",
          409,
          {
            locationId: targetLocation.id,
            capacity,
            occupiedCount,
            incomingCount: changedItems.length,
          },
        );
      }

      const occurredAt = new Date().toISOString();
      const assignedItemIds: string[] = [];
      const movedItemIds: string[] = [];
      const unchangedItemIds: string[] = [];
      const resultingRevisionByItem = new Map<string, number>();
      const impactedIntakeIds = new Set<string>();
      const impactedLocationIds = new Set<string>();

      for (const item of lockedItems.rows) {
        const currentRevision = Number(item.storage_revision);
        if (item.storage_location_id === parsed.targetLocationId) {
          unchangedItemIds.push(item.item_id);
          resultingRevisionByItem.set(item.item_id, currentRevision);
          continue;
        }

        const beforeLocation = item.storage_location_id
          ? locationById.get(item.storage_location_id) as LockedLocationRow
          : null;
        const eventType = beforeLocation ? "MOVED" : "ASSIGNED";
        const updated = await transaction.query<{ storage_revision: number | string }>(
          `UPDATE laundry_items
              SET storage_location_id = $3,
                  storage_revision = storage_revision + 1,
                  stored_at = $4::timestamptz,
                  updated_at = $4::timestamptz
            WHERE store_id = $1 AND id = $2 AND storage_revision = $5
            RETURNING storage_revision`,
          [storeId, item.item_id, parsed.targetLocationId, occurredAt, currentRevision],
        );
        const nextRevision = Number(updated.rows[0]?.storage_revision ?? -1);
        if (nextRevision !== currentRevision + 1) {
          throw new IntakeServiceError(
            "STORAGE_REVISION_CONFLICT",
            "다른 화면에서 보관 위치가 변경되었습니다. 새로고침 후 다시 시도해 주세요.",
            409,
            { itemId: item.item_id, currentStorageRevision: currentRevision },
          );
        }

        await transaction.query(
          `INSERT INTO item_storage_events (
             id, store_id, laundry_item_id, event_type,
             from_location_id, from_location_code, from_location_label,
             to_location_id, to_location_code, to_location_label,
             storage_revision, idempotency_key, actor_role, reason, occurred_at
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7,
             $8, $9, $10,
             $11, $12, 'LOCAL_API', $13, $14::timestamptz
           )`,
          [
            randomUUID(),
            storeId,
            item.item_id,
            eventType,
            beforeLocation?.id ?? null,
            beforeLocation?.code ?? null,
            beforeLocation?.label ?? null,
            targetLocation.id,
            targetLocation.code,
            targetLocation.label,
            nextRevision,
            storageEventKey(idempotencyKey, item.item_id),
            eventType === "MOVED" ? "완성품 보관 위치 이동" : "완성품 보관 위치 배정",
            occurredAt,
          ],
        );
        await transaction.query(
          `INSERT INTO status_events (
             id, store_id, intake_id, laundry_item_id, event_type, idempotency_key,
             before_state, after_state, reason, actor_role, occurred_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7::jsonb, $8::jsonb, $9, 'LOCAL_API', $10::timestamptz
           )`,
          [
            randomUUID(),
            storeId,
            item.intake_id,
            item.item_id,
            eventType === "MOVED" ? "ITEM_STORAGE_MOVED" : "ITEM_STORAGE_ASSIGNED",
            `${ASSIGN_STORAGE_SCOPE}:${idempotencyKey}:status:${item.item_id}`,
            JSON.stringify({
              storageLocationId: beforeLocation?.id ?? null,
              storageLocationCode: beforeLocation?.code ?? null,
              storageRevision: currentRevision,
            }),
            JSON.stringify({
              storageLocationId: targetLocation.id,
              storageLocationCode: targetLocation.code,
              storageRevision: nextRevision,
              storedAt: occurredAt,
            }),
            eventType === "MOVED" ? "완성품 보관 위치 이동" : "완성품 보관 위치 배정",
            occurredAt,
          ],
        );

        if (beforeLocation) {
          movedItemIds.push(item.item_id);
          impactedLocationIds.add(beforeLocation.id);
        } else {
          assignedItemIds.push(item.item_id);
        }
        impactedLocationIds.add(targetLocation.id);
        impactedIntakeIds.add(item.intake_id);
        resultingRevisionByItem.set(item.item_id, nextRevision);
      }

      if (impactedLocationIds.size > 0) {
        await transaction.query(
          `UPDATE storage_locations
              SET version = version + 1,
                  updated_at = $3::timestamptz
            WHERE store_id = $1 AND id = ANY($2::uuid[])`,
          [storeId, [...impactedLocationIds].sort(), occurredAt],
        );
      }
      if (impactedIntakeIds.size > 0) {
        await transaction.query(
          `UPDATE laundry_intakes
              SET version = version + 1,
                  updated_at = $3::timestamptz
            WHERE store_id = $1 AND id = ANY($2::uuid[])`,
          [storeId, [...impactedIntakeIds].sort(), occurredAt],
        );
      }

      const refreshedTarget = await findLocation(transaction, storeId, parsed.targetLocationId);
      if (!refreshedTarget) {
        throw new IntakeServiceError(
          "STORAGE_LOCATION_NOT_FOUND",
          "배정한 보관 위치를 찾을 수 없습니다.",
          500,
        );
      }
      const assignment: StorageAssignmentResult = {
        targetLocation: refreshedTarget,
        assignedItemIds,
        movedItemIds,
        unchangedItemIds,
        items: lockedItems.rows.map((item) => ({
          itemId: item.item_id,
          storageRevision: resultingRevisionByItem.get(item.item_id) as number,
          storageLocationId: parsed.targetLocationId,
        })),
        occurredAt,
      };
      await transaction.query(
        `UPDATE api_idempotency_keys
            SET response_body = $4::jsonb
          WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
        [storeId, ASSIGN_STORAGE_SCOPE, idempotencyKey, JSON.stringify(assignment)],
      );
      return { assignment, replayed: false };
    });
  }
}
