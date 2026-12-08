// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { completableWorkStateSchema } from "@/domain/completion-contracts";
import type { HandoffActionInput, PhysicalCustodyState } from "@/domain/handoff-contracts";
import { idempotencyKeySchema } from "@/domain/intake-contracts";
import { WORK_STATES, type HoldState, type PaymentState, type WorkState } from "@/domain/laundry-workflow";
import { TAG_LABEL_PATTERN, tagRingPosition } from "@/domain/tag-sequence";
import { CompletionCore } from "@/server/completion-core";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import type { HandoffService } from "@/server/handoff-service";
import { readIntakeSubmissionBody } from "@/server/intake-submission-http";
import { readPaymentHandoffSummaries } from "@/server/payment-ledger-reader";
import { StorageService } from "@/server/storage-service";

export const LOCAL_FINISHED_SHELF_CODE = "OFFLINE-READY";

const tagSchema = z.string().trim().length(6).regex(TAG_LABEL_PATTERN)
  .refine((tag) => tag !== "00-000" && tagRingPosition(tag) !== null);
const commandSchema = z.strictObject({ tag: tagSchema, itemId: z.uuid(), operationKey: idempotencyKeySchema });
const garmentSchema = z.strictObject({
  intakeId: z.uuid(),
  intakeNo: z.string(),
  itemId: z.uuid(),
  tag: tagSchema,
  itemName: z.string(),
  workState: z.enum(WORK_STATES),
  custodyState: z.enum(["STORE", "CUSTOMER"]),
  storageLocationCode: z.string().nullable(),
});

type Garment = z.infer<typeof garmentSchema>;
type Command = z.infer<typeof commandSchema>;
type GarmentRow = {
  intake_id: string;
  intake_no: string;
  intake_version: string | number;
  intake_hold_state: HoldState;
  item_id: string;
  item_name: string;
  item_updated_at: Date | string;
  item_hold_state: HoldState;
  tag_assignment_id: string;
  tag_label: string;
  payment_state: PaymentState;
  custody_state: PhysicalCustodyState;
  work_state: WorkState;
  storage_location_id: string | null;
  storage_location_code: string | null;
  storage_revision: string | number;
  effective_handoff_method: "UNDECIDED" | "STORE_PICKUP";
  handed_off_at: Date | string | null;
  handoff_revision: string | number;
};
type WorkAction = "complete" | "handoff";
type LocalGarmentPorts = {
  handoff?: (database: LaundryDatabase) => Pick<HandoffService, "applyAction">;
};

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function respond(action: () => Promise<Garment | (Garment & { replayed: boolean })>): Promise<Response> {
  try {
    return json(await action());
  } catch (error) {
    if (error instanceof IntakeServiceError) {
      return json({ error: { code: error.code, message: error.message } }, error.status);
    }
    if (error instanceof z.ZodError) {
      return json({ error: { code: "INVALID_GARMENT_REQUEST", message: "번호택과 요청 정보를 확인해 주세요." } }, 400);
    }
    return json({ error: { code: "GARMENT_RESULT_UNCERTAIN", message: "품목 처리 결과를 확인하지 못했습니다. 같은 요청 번호로 다시 확인해 주세요." } }, 500);
  }
}

function asGarment(row: GarmentRow): Garment {
  return garmentSchema.parse({
    intakeId: row.intake_id,
    intakeNo: row.intake_no,
    itemId: row.item_id,
    tag: row.tag_label,
    itemName: row.item_name,
    workState: row.work_state,
    custodyState: row.custody_state,
    storageLocationCode: row.storage_location_code,
  });
}

async function selectGarment(executor: QueryExecutor, storeId: string, tag: string, itemId?: string): Promise<GarmentRow> {
  const { rows } = await executor.query<GarmentRow>(
    `SELECT intake.id AS intake_id, intake.intake_no, intake.version AS intake_version,
            intake.hold_state AS intake_hold_state, intake.payment_state,
            item.id AS item_id, item.item_name, item.updated_at AS item_updated_at, item.hold_state AS item_hold_state,
            item.work_state, item.custody_state, item.storage_location_id, location.code AS storage_location_code,
            item.storage_revision, item.handed_off_at, item.handoff_revision,
            COALESCE(item.handoff_method_override, intake.outbound_handoff_method) AS effective_handoff_method,
            assignment.id AS tag_assignment_id, assignment.tag_label
       FROM tag_assignments assignment
       JOIN laundry_items item ON item.store_id = assignment.store_id AND item.id = assignment.laundry_item_id
       JOIN laundry_intakes intake ON intake.store_id = item.store_id AND intake.id = item.intake_id
       LEFT JOIN storage_locations location ON location.store_id = item.store_id AND location.id = item.storage_location_id
       WHERE assignment.store_id = $1 AND upper(btrim(assignment.tag_label)) = $2 AND assignment.released_at IS NULL
         AND ($3::uuid IS NULL OR item.id = $3::uuid)
         AND intake.intake_state = 'CONFIRMED' AND intake.cancelled_at IS NULL AND item.cancelled_at IS NULL
         AND intake.source IN ('WALK_IN', 'PHONE') AND intake.source_order_id IS NULL AND intake.sync_state = 'LOCAL_ONLY'
         AND item.custody_state IN ('STORE', 'CUSTOMER')
         AND COALESCE(item.handoff_method_override, intake.outbound_handoff_method) IN ('UNDECIDED', 'STORE_PICKUP')
       ORDER BY (item.custody_state = 'STORE') DESC, assignment.assigned_at DESC, assignment.id
       LIMIT 2`,
    [storeId, tag, itemId ?? null],
  );
  const [item, other] = rows;
  if (!item) throw new IntakeServiceError("TAG_NOT_FOUND", "해당 번호택 품목을 찾을 수 없습니다.", 404);
  if (other && item.custody_state === other.custody_state) {
    throw new IntakeServiceError("TAG_AMBIGUOUS", "같은 번호택의 품목이 여러 건입니다. 해당 접수를 확인해 주세요.", 409);
  }
  return item;
}

function shareTransaction(transaction: QueryExecutor): LaundryDatabase {
  return {
    query: (sql, parameters) => transaction.query(sql, parameters),
    transaction: (run) => run(transaction),
  };
}

async function completeAndStore(database: LaundryDatabase, storeId: string, row: GarmentRow, key: string) {
  const { rows: [location] } = await database.query<{ id: string }>(
    "SELECT id FROM storage_locations WHERE store_id = $1 AND code = $2 AND is_active",
    [storeId, LOCAL_FINISHED_SHELF_CODE],
  );
  if (!location) throw new IntakeServiceError("LOCAL_FINISHED_SHELF_MISSING", "완성품 보관 위치를 찾을 수 없습니다.", 409);
  if (row.custody_state !== "STORE") {
    throw new IntakeServiceError("COMPLETION_ITEM_ALREADY_SHIPPED", "이미 인도된 품목입니다.", 409);
  }
  const workState = completableWorkStateSchema.safeParse(row.work_state);
  if (!workState.success) {
    throw new IntakeServiceError("COMPLETION_ITEM_STATE_INVALID", "작업 대기 또는 작업 중인 품목만 완성할 수 있습니다.", 409);
  }
  await new CompletionCore(database).complete(storeId, { items: [{
    itemId: row.item_id,
    expectedItemUpdatedAt: new Date(row.item_updated_at).toISOString(),
    expectedTagAssignmentId: row.tag_assignment_id,
    expectedWorkState: workState.data,
  }] }, key);
  await new StorageService(database).assign(storeId, { targetLocationId: location.id, items: [{
    itemId: row.item_id,
    expectedStorageRevision: Number(row.storage_revision),
    expectedTagAssignmentId: row.tag_assignment_id,
  }] }, key);
}

async function handToCustomer(
  database: LaundryDatabase,
  storeId: string,
  row: GarmentRow,
  key: string,
  handoff: NonNullable<LocalGarmentPorts["handoff"]>,
) {
  if (row.work_state !== "COMPLETED" || row.storage_location_id === null || row.custody_state !== "STORE") {
    throw new IntakeServiceError("LOCAL_HANDOFF_NOT_READY", "매장에 보관된 완성품만 출고할 수 있습니다.", 409);
  }
  const summary = (await readPaymentHandoffSummaries(database, storeId, [row.intake_id]))?.get(row.intake_id);
  if (!summary) {
    throw new IntakeServiceError("LOCAL_HANDOFF_LEDGER_UNAVAILABLE", "수납 장부 확인 후 다시 출고해 주세요.", 409);
  }
  const selection: HandoffActionInput["items"][number] = {
    itemId: row.item_id,
    expectedItemUpdatedAt: new Date(row.item_updated_at).toISOString(),
    expectedItemWorkState: row.work_state,
    expectedItemHoldState: row.item_hold_state,
    expectedIntakeVersion: Number(row.intake_version),
    expectedIntakeHoldState: row.intake_hold_state,
    expectedPaymentState: row.payment_state,
    expectedPaymentLedgerRevision: summary.ledgerRevision,
    expectedTagAssignmentId: row.tag_assignment_id,
    expectedStorageLocationId: row.storage_location_id,
    expectedStorageRevision: Number(row.storage_revision),
    expectedOutboundHandoffMethod: row.effective_handoff_method,
    expectedCustodyState: row.custody_state,
    expectedHandedOffAt: row.handed_off_at === null ? null : new Date(row.handed_off_at).toISOString(),
    expectedHandoffRevision: Number(row.handoff_revision),
    expectedOrderHubLinked: false,
  };
  await handoff(database).applyAction(storeId, { action: "CUSTOMER_HANDOFF", items: [selection] }, key);
}

export function createLocalGarmentWork(database: LaundryDatabase, storeId: string, ports: LocalGarmentPorts = {}) {
  async function changeGarment(action: WorkAction, { tag, itemId, operationKey }: Command) {
    const scope = `offline.local-garment.${action}.v1`;
    const hash = createHash("sha256").update(JSON.stringify([tag, itemId])).digest("hex");
    const nativeKey = createHash("sha256").update(JSON.stringify([scope, operationKey])).digest("hex");
    return database.transaction(async (transaction) => {
      const lock = await transaction.query("SELECT id FROM stores WHERE id = $1 FOR UPDATE", [storeId]);
      if (!lock.rows.length) throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
      const { rows: [stored] } = await transaction.query<{ request_sha256: string; resource_id: string; response_body: unknown }>(
        `SELECT request_sha256, resource_id, response_body FROM api_idempotency_keys
         WHERE store_id = $1 AND scope = $2 AND idempotency_key = $3`,
        [storeId, scope, operationKey],
      );
      if (stored) {
        if (stored.request_sha256 !== hash) {
          throw new IntakeServiceError("IDEMPOTENCY_CONFLICT", "같은 요청 번호가 다른 품목에 사용되었습니다.", 409);
        }
        const previous = garmentSchema.safeParse(stored.response_body);
        if (!previous.success || previous.data.tag !== tag || previous.data.itemId !== itemId || stored.resource_id !== itemId) {
          throw new IntakeServiceError("IDEMPOTENCY_RECORD_BROKEN", "이전 품목 처리 결과를 확인할 수 없습니다.", 500);
        }
        return { ...previous.data, replayed: true };
      }

      const row = await selectGarment(transaction, storeId, tag);
      if (row.item_id !== itemId) {
        throw new IntakeServiceError("GARMENT_TAG_CHANGED", "번호택에 연결된 품목이 바뀌었습니다. 다시 조회해 주세요.", 409);
      }
      const native = shareTransaction(transaction);
      if (action === "complete") {
        await completeAndStore(native, storeId, row, nativeKey);
      } else {
        if (!ports.handoff) throw new IntakeServiceError("LOCAL_HANDOFF_UNAVAILABLE", "오프라인 출고 기능이 준비되지 않았습니다.", 503);
        await handToCustomer(native, storeId, row, nativeKey, ports.handoff);
      }
      const result = asGarment(await selectGarment(transaction, storeId, tag, row.item_id));
      await transaction.query(
        `INSERT INTO api_idempotency_keys
           (id, store_id, scope, idempotency_key, request_sha256, resource_type, resource_id, response_body)
         VALUES ($1, $2, $3, $4, $5, 'laundry_item', $6, $7::jsonb)`,
        [randomUUID(), storeId, scope, operationKey, hash, result.itemId, JSON.stringify(result)],
      );
      return { ...result, replayed: false };
    });
  }

  return {
    findTag: (request: Request) => respond(async () => {
      const query = new URL(request.url).searchParams;
      if (query.size !== 1) throw new IntakeServiceError("INVALID_GARMENT_REQUEST", "번호택 하나를 입력해 주세요.", 400);
      const tag = tagSchema.parse(query.get("tag"));
      return asGarment(await selectGarment(database, storeId, tag));
    }),
    completeTag: (request: Request) => respond(async () =>
      changeGarment("complete", commandSchema.parse(await readIntakeSubmissionBody(request)))),
    handoffTag: (request: Request) => respond(async () =>
      changeGarment("handoff", commandSchema.parse(await readIntakeSubmissionBody(request)))),
  };
}
