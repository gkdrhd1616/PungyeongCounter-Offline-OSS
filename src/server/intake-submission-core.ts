// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { intakeDeliveryPlanSchema, sameIntakeDeliveryPlan } from "@/domain/intake-delivery-plan";
import { prepareIntakeDelivery, type OrderHubDeliveryScheduleReader } from "@/server/intake-delivery-preparation";
import { IntakeCore, type IntakeCoreOptions } from "@/device-core/intake-core";
import { normalizeCustomerFullPhone } from "@/domain/customer-identity";
import type { CreateIntakeInput, IntakeDetail } from "@/domain/intake-contracts";
import {
  intakeSubmissionHashSource, intakeSubmissionRequestSchema, intakeSubmissionResultSchema,
  INTAKE_SUBMISSION_REJECTION_RESOURCE_TYPE, intakeSubmissionFailureReceiptSchema, intakeTagOverlapsSchema,
  type IntakeSubmissionFailureReceipt, type IntakeSubmissionRequest, type IntakeSubmissionResult,
} from "@/domain/intake-submission-contracts";
import { readNumberTag } from "@/domain/number-tag-input";
import { allocateTagLabels } from "@/domain/tag-sequence";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { assertNewIntakeExpectedDateNotPast } from "@/server/intake-expected-date-guard";
import { matchesSubmittedAttributes } from "@/domain/intake-item-attribute-matching";
import { INTAKE_PHYSICAL_TAG_SUBMIT_SCOPE, INTAKE_PHYSICAL_TAG_SUBMIT_SCOPES, intakePhysicalTagSubmissionRequestSchema,
  intakePhysicalTagSubmissionHashSource, type IntakePhysicalTagSubmissionRequest, type IntakePhysicalTags } from "@/domain/intake-physical-tag-submission-contracts";

const SUBMIT_SCOPE = "intake.submit.v1";
const CREATE_SCOPE = "intake.create.v1";
/** Every scope under which a create key is answered or refused inside the submit store lock. */
export const INTAKE_KEY_SCOPES = [SUBMIT_SCOPE, CREATE_SCOPE, "intake.submit.products.v2", "intake.create.products.v2", ...INTAKE_PHYSICAL_TAG_SUBMIT_SCOPES];
type Receipt = { id: string; request_sha256: string; resource_id: string; resource_type: string; response_body: unknown };
type Binding = { createKey: string; requestSha256: string; intakeId?: string };

/** The details a recorded rejection carries back to the screen (identity candidates, D③-1 tag overlaps). */
export function submissionFailureDetails(failure: IntakeSubmissionFailureReceipt): Record<string, unknown> | undefined {
  const details = {
    ...(failure.error.candidates ? { candidates: failure.error.candidates } : {}),
    ...(failure.error.tagOverlaps ? { tagOverlaps: failure.error.tagOverlaps } : {}),
  };
  return Object.keys(details).length ? details : undefined;
}

/** Server-only (D③-1): each item's 번호택 color code from the verified physical tags, by item index (null: none). */
export function physicalTagColorCodes(itemCount: number, physicalTags: IntakePhysicalTags | undefined): (string | null)[] | undefined {
  if (!physicalTags) return undefined;
  return Array.from({ length: itemCount }, (_, index) => {
    const tag = readNumberTag(physicalTags.find((entry) => entry.itemIndex === index)?.tag);
    const code = tag?.fields.colorCode;
    return typeof code === "string" ? code : null;
  });
}

export class IntakeSubmissionError extends IntakeServiceError {
  constructor(code: string, message: string, status: number,
    public readonly disposition: "RETAIN" | "NOT_APPLIED", public readonly binding: Binding,
    details?: Record<string, unknown>, public readonly originalError?: unknown) {
    super(code, message, status, details);
  }
}

/** Child services share the outer executor; this adapter must never BEGIN or commit. */
function boundDatabase(tx: QueryExecutor): LaundryDatabase {
  return {
    query: <Row>(sql: string, parameters?: unknown[]) => tx.query<Row>(sql, parameters),
    transaction: <Result>(callback: (executor: QueryExecutor) => Promise<Result>) => callback(tx),
  };
}
const creationAuditSchema = z.object({
  intakeState: z.literal("DRAFT"), itemCount: z.number().int().positive(), tagLabels: z.array(z.string()),
  processLineCount: z.number().int().positive().optional(),
  outboundHandoffMethod: z.enum(["UNDECIDED", "STORE_PICKUP", "ORDERHUB_DELIVERY", "LOCKER"]).optional(),
  deliveryPlan: intakeDeliveryPlanSchema.optional(),
  pricing: z.object({ subtotalWon: z.number(), discountWon: z.number(), serviceFeeWon: z.number(), totalWon: z.number(), complete: z.boolean(), hasStartingPriceItems: z.boolean() }),
});
function equals(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }

async function unchangedLegacyDraft(tx: QueryExecutor, storeId: string, createKey: string, input: CreateIntakeInput, detail: IntakeDetail): Promise<boolean> {
  if (detail.version !== 1 || detail.intakeState !== "DRAFT" || detail.workState !== "NOT_INSPECTED"
    || detail.holdState !== "NONE" || detail.syncState !== "LOCAL_ONLY" || detail.outboundHandoffMethod !== (input.outboundHandoffMethod ?? "UNDECIDED")
    || !sameIntakeDeliveryPlan(detail.deliveryPlan, input.deliveryPlan)
    || detail.confirmedAt !== null || detail.shippedAt !== null || detail.shippedItemCount !== 0) return false;
  const expectedTags = input.lastTagLabel ? allocateTagLabels(input.lastTagLabel, input.items.length)
    : input.items.map((item) => item.tagLabel!);
  if (expectedTags === null || !equals(detail.tags, expectedTags) || detail.itemCount !== input.items.length || detail.items.length !== input.items.length) return false;
  if ((input.customer.id !== undefined && input.customer.id !== detail.customer.id)
    || detail.customer.name !== input.customer.name || detail.customer.phone !== normalizeCustomerFullPhone(input.customer.phone)
    || detail.customer.address !== (input.customer.address ?? null) || detail.customer.memo !== (input.customer.memo ?? null)
    || detail.source !== input.source || detail.sourceOrderId !== (input.sourceOrderId ?? null)
    || detail.expectedDeliveryDate !== (input.expectedDeliveryDate ?? null)) return false;
  for (const [index, item] of detail.items.entries()) {
    const original = input.items[index];
    const expectedTiming = input.paymentTimingOverride ?? original.paymentTimingOverride ?? original.paymentTiming;
    if (item.itemSeq !== index + 1 || item.tagLabel !== expectedTags[index] || item.tagProvider !== "PAPER_TAG"
      || item.catalogItemId !== (original.catalogItemId ?? null) || item.laundryMethodId !== (original.laundryMethodId ?? null)
      || (expectedTiming !== undefined && item.paymentTiming !== expectedTiming)
      || (expectedTiming !== undefined
        && item.processLines?.some((line) => line.role === "BASE" && line.paymentTiming !== expectedTiming))
      || item.colorOrFeatures !== (original.colorOrFeatures ?? null)
      || !matchesSubmittedAttributes(item.attributes, original.attributeSelections)
      || (!original.catalogItemId && item.itemName !== original.itemName)
      || (original.catalogItemId && item.itemName !== item.catalogItemName)
      || (!original.laundryMethodId && item.treatment !== (original.treatment ?? null))
      || (original.manualPriceWon !== undefined && (item.pricingOverrideSource !== "MANUAL" || item.manualPriceWon !== original.manualPriceWon))
      || (original.manualPriceWon === undefined && item.pricingOverrideSource === "MANUAL")
      || (original.price?.mode === "UNDECIDED" && (item.listPriceWon !== null || item.finalPriceWon !== null
        || item.isStartingPrice || item.processLines?.[0]?.priceStatus !== "UNDECIDED"))
      || original.additionalProcesses?.some((line, index) => line.price?.mode === "UNDECIDED"
        && (item.processLines?.[index + 1]?.priceStatus !== "UNDECIDED"
          || item.processLines?.[index + 1]?.listPriceWon !== null || item.processLines?.[index + 1]?.finalPriceWon !== null
          || item.processLines?.[index + 1]?.isStartingPrice))
      || original.additionalProcesses?.some((line, index) => {
        const expectedLineTiming = input.paymentTimingOverride ?? line.paymentTimingOverride ?? line.paymentTiming;
        return expectedLineTiming !== undefined && item.processLines?.[index + 1]?.paymentTiming !== expectedLineTiming;
      })
      || (item.pricingOverrideSource === "METHOD" && !original.laundryMethodId)
      || item.workState !== "NOT_INSPECTED" || item.holdState !== "NONE" || item.completedAt !== null
      || item.custodyState !== "STORE" || item.handoffRevision !== 0 || item.handedOffAt !== null
      || item.outboundHandoffMethod !== (input.outboundHandoffMethod ?? "UNDECIDED") || item.shippedAt !== null || item.cancelledAt !== null) return false;
  }
  const integrity = (await tx.query<{ pristine: boolean }>(`SELECT
    i.created_at=i.updated_at AND i.payment_state='UNPAID'
    AND NOT EXISTS(SELECT 1 FROM laundry_items item WHERE item.store_id=i.store_id AND item.intake_id=i.id
      AND (item.updated_at<>item.created_at OR item.storage_revision<>0 OR item.storage_location_id IS NOT NULL OR item.stored_at IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM native_payment_allocations a WHERE a.store_id=i.store_id AND a.intake_id=i.id)
    AND (SELECT COUNT(*) FROM tag_assignments tag JOIN laundry_items item ON item.id=tag.laundry_item_id AND item.store_id=tag.store_id
      WHERE item.store_id=i.store_id AND item.intake_id=i.id)=$3::integer AS pristine
    FROM laundry_intakes i WHERE i.store_id=$1::uuid AND i.id=$2::uuid`, [storeId, detail.id, input.items.length])).rows[0];
  if (!integrity?.pristine) return false;
  const events = (await tx.query<{ event_type: string; idempotency_key: string; after_state: unknown }>(
    "SELECT event_type,idempotency_key,after_state FROM status_events WHERE store_id=$1::uuid AND intake_id=$2::uuid", [storeId, detail.id])).rows;
  if (events.length !== 1 || events[0].event_type !== "INTAKE_CREATED" || events[0].idempotency_key !== `${CREATE_SCOPE}:${createKey}`) return false;
  const audit = creationAuditSchema.safeParse(events[0].after_state);
  if (!audit.success || audit.data.itemCount !== detail.itemCount || !equals(audit.data.tagLabels, detail.tags)) return false;
  if (audit.data.outboundHandoffMethod !== input.outboundHandoffMethod
    || !sameIntakeDeliveryPlan(audit.data.deliveryPlan, input.deliveryPlan)) return false;
  const expectedProcessLines = input.items.reduce((count, item) => count
    + (item.additionalProcesses !== undefined || item.price?.mode === "UNDECIDED" ? (item.additionalProcesses?.length ?? 0) + 1 : 0), 0);
  const actualProcessLines = detail.items.reduce((count, item) => count + (item.processLines?.length ?? 0), 0);
  if (actualProcessLines !== expectedProcessLines
    || (expectedProcessLines > 0 && audit.data.processLineCount !== expectedProcessLines)) return false;
  const pricing = audit.data.pricing;
  return pricing.subtotalWon === detail.subtotalWon && pricing.discountWon === detail.discountWon
    && pricing.serviceFeeWon === detail.serviceFeeWon && pricing.totalWon === detail.totalWon
    && pricing.complete === detail.pricingComplete && pricing.hasStartingPriceItems === detail.hasStartingPriceItems;
}

type SubmissionIntakeOptions<PickupVerification> = Pick<IntakeCoreOptions, "prepared" | "tagColorCodes"> & {
  pickupPreverification?: PickupVerification;
};

type IntakeSubmissionPorts<PickupVerification> = {
  managedIntake?: {
    readDeliverySchedule: OrderHubDeliveryScheduleReader;
    preverifyPickup(database: LaundryDatabase, storeId: string, createKey: string, input: CreateIntakeInput): Promise<PickupVerification | undefined>;
    createService(database: LaundryDatabase, options: SubmissionIntakeOptions<PickupVerification>, hasPhysicalTags: boolean): Pick<IntakeCore, "create" | "get" | "confirm">;
  };
  physicalTags?: {
    assertEnabled(): void;
    record(tx: QueryExecutor, storeId: string, intakeId: string, entries: IntakePhysicalTags, sourceRef: { createKey: string }): Promise<void>;
  };
  recordConfirmation?(tx: QueryExecutor, storeId: string, intakeId: string): Promise<void>;
  afterConfirmation?(database: LaundryDatabase, storeId: string, intakeId: string): Promise<void>;
};

export class IntakeSubmissionCore<PickupVerification = unknown> {
  constructor(
    private readonly database: LaundryDatabase,
    private readonly ports: IntakeSubmissionPorts<PickupVerification> = {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  async submit(storeId: string, request: IntakeSubmissionRequest): Promise<IntakeSubmissionResult> {
    const parsed = intakeSubmissionRequestSchema.parse(request);
    return this.submitParsed(storeId, parsed);
  }

  async submitWithPhysicalTags(storeId: string, request: IntakePhysicalTagSubmissionRequest): Promise<IntakeSubmissionResult> {
    const parsed = intakePhysicalTagSubmissionRequestSchema.parse(request);
    if (!this.ports.physicalTags) {
      throw new IntakeServiceError("PHYSICAL_TAGS_DISABLED", "번호택 기록 기능이 꺼져 있습니다.", 400);
    }
    this.ports.physicalTags.assertEnabled();
    return this.submitParsed(storeId, parsed, parsed.physicalTags);
  }

  private async submitParsed(storeId: string, parsed: IntakeSubmissionRequest, physicalTags?: IntakePhysicalTags): Promise<IntakeSubmissionResult> {
    const scope = physicalTags ? INTAKE_PHYSICAL_TAG_SUBMIT_SCOPE : SUBMIT_SCOPE;
    const requestSha256 = createHash("sha256").update(physicalTags
      ? intakePhysicalTagSubmissionHashSource({ ...parsed, physicalTags }) : intakeSubmissionHashSource(parsed.input)).digest("hex");
    const binding: Binding = { createKey: parsed.createKey, requestSha256 };
    let legacyExists = false;
    const retain = (code: string, message: string, status = 409): never => {
      throw new IntakeSubmissionError(code, message, status, "RETAIN", { ...binding });
    };
    try {
      const managedIntake = this.ports.managedIntake;
      const deliveryPreparation = managedIntake && await prepareIntakeDelivery(this.database, storeId, parsed.createKey, parsed.input,
        [scope, CREATE_SCOPE], managedIntake.readDeliverySchedule);
      const pickupPreverification = await managedIntake?.preverifyPickup(this.database, storeId, parsed.createKey, parsed.input);
      const outcome = await this.database.transaction<IntakeSubmissionResult | IntakeSubmissionFailureReceipt>(async (tx) => {
        const store = await tx.query("SELECT id FROM stores WHERE id=$1::uuid FOR UPDATE", [storeId]);
        if (store.rows.length === 0) throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
        const otherScopes = [SUBMIT_SCOPE, "intake.submit.products.v2", "intake.create.products.v2", ...INTAKE_PHYSICAL_TAG_SUBMIT_SCOPES].filter(value => value !== scope);
        if ((await tx.query(`SELECT id FROM api_idempotency_keys WHERE store_id=$1::uuid AND idempotency_key=$2 AND scope=ANY($3::text[])`,
          [storeId, parsed.createKey, otherScopes])).rows.length) retain("IDEMPOTENCY_KEY_REUSED", "다른 접수 형식에 사용한 요청 번호입니다. 최초 저장 요청을 보존해 주세요.");
        const saved = (await tx.query<Receipt>(`SELECT id,request_sha256,resource_id,resource_type,response_body FROM api_idempotency_keys
          WHERE store_id=$1::uuid AND scope=$2 AND idempotency_key=$3`, [storeId, scope, parsed.createKey])).rows[0];
        if (saved) {
          if (saved.request_sha256 !== requestSha256) retain("IDEMPOTENCY_KEY_REUSED", "이 요청 번호로 다른 접수가 이미 처리되었습니다. 보낸 저장 요청을 보존하고 기존 결과를 확인해 주세요.");
          if (saved.resource_type === INTAKE_SUBMISSION_REJECTION_RESOURCE_TYPE) {
            const failure = intakeSubmissionFailureReceiptSchema.safeParse(saved.response_body);
            if (!failure.success) return retain("SUBMISSION_RECORD_BROKEN", "종료된 접수 요청 결과를 확인해야 합니다.", 500);
            if (saved.resource_id !== saved.id || failure.data.error.createKey !== parsed.createKey || failure.data.error.requestSha256 !== requestSha256) {
              return retain("SUBMISSION_RECORD_BROKEN", "종료된 접수 요청의 연결을 확인해야 합니다.", 500);
            }
            const closedCreate = (await tx.query<Receipt>(`SELECT id,request_sha256,resource_id,resource_type,response_body FROM api_idempotency_keys
              WHERE store_id=$1::uuid AND scope=$2 AND idempotency_key=$3`, [storeId, CREATE_SCOPE, parsed.createKey])).rows[0];
            const sameFailure = intakeSubmissionFailureReceiptSchema.safeParse(closedCreate?.response_body);
            if (!closedCreate || closedCreate.resource_type !== INTAKE_SUBMISSION_REJECTION_RESOURCE_TYPE
              || closedCreate.id !== closedCreate.resource_id || closedCreate.request_sha256 !== requestSha256
              || !sameFailure.success || !equals(sameFailure.data, failure.data)) {
              return retain("SUBMISSION_RECORD_BROKEN", "이전 버전 접수 요청의 종료 기록을 확인해야 합니다.", 500);
            }
            return failure.data;
          }
          const result = intakeSubmissionResultSchema.safeParse(saved.response_body);
          if (!result.success) return retain("SUBMISSION_RECORD_BROKEN", "기존 접수 결과를 확인해야 합니다. 새 접수로 다시 만들지 않습니다.", 500);
          if (saved.resource_type !== "laundry_intake" || result.data.intakeId !== saved.resource_id
            || result.data.createKey !== parsed.createKey || result.data.requestSha256 !== requestSha256) {
            retain("SUBMISSION_RECORD_BROKEN", "기존 접수 결과를 확인해야 합니다. 새 접수로 다시 만들지 않습니다.", 500);
          }
          const owner = await tx.query(`SELECT i.id FROM laundry_intakes i JOIN customers c ON c.id=i.customer_id AND c.store_id=i.store_id
            WHERE i.store_id=$1::uuid AND i.id=$2::uuid AND c.id=$3::uuid`, [storeId, saved.resource_id, result.data.intake.customer.id]);
          if (owner.rows.length === 0) retain("SUBMISSION_RECORD_BROKEN", "기존 접수 결과의 매장 연결을 확인해야 합니다.", 500);
          binding.intakeId = saved.resource_id;
          return { ...result.data, replayed: true };
        }

        const legacy = (await tx.query<Receipt>(`SELECT id,request_sha256,resource_id,resource_type,response_body FROM api_idempotency_keys
          WHERE store_id=$1::uuid AND scope=$2 AND idempotency_key=$3`, [storeId, CREATE_SCOPE, parsed.createKey])).rows[0];
        if (legacy) {
          if (physicalTags) retain("IDEMPOTENCY_KEY_REUSED", "기존 접수 요청에 번호택을 덧붙일 수 없습니다. 최초 요청을 보존해 주세요.");
          legacyExists = true;
          if (legacy.request_sha256 !== requestSha256) retain("IDEMPOTENCY_KEY_REUSED", "같은 접수 요청 번호의 원문이 다릅니다. 보낸 저장 요청을 보존하고 기존 접수를 확인해 주세요.");
          if (legacy.resource_type !== "laundry_intake") retain("SUBMISSION_RECORD_BROKEN", "이전 접수 요청의 연결을 확인해야 합니다.", 500);
          const locked = await tx.query("SELECT id FROM laundry_intakes WHERE store_id=$1::uuid AND id=$2::uuid FOR UPDATE", [storeId, legacy.resource_id]);
          if (locked.rows.length === 0) retain("SUBMISSION_RECORD_BROKEN", "이전 접수 요청의 기록을 찾을 수 없습니다. 보낸 저장 요청을 보존해 주세요.", 500);
          binding.intakeId = legacy.resource_id;
        }

        // The store lock survives rollback to this savepoint. No late original
        // request can slip between removing failed work and sealing its key.
        await tx.query("SAVEPOINT intake_submission_write");
        try {
          const input = parsed.input;
          if (!managedIntake && (input.source === "ORDERHUB" || input.outboundHandoffMethod === "ORDERHUB_DELIVERY")) {
            throw new IntakeServiceError("INTAKE_INTEGRATION_DISABLED", "이 접수 방식은 온라인 연동이 필요합니다.", 400);
          }
          // UI2-11b: only a brand-new reception is checked. A stored result or rejection was replayed
          // above, and a legacy create.v1 draft under this key is confirmed whatever its date.
          if (!legacyExists) await assertNewIntakeExpectedDateNotPast(tx, storeId, parsed.input, this.now());
          const tagColorCodes = physicalTagColorCodes(parsed.input.items.length, physicalTags);
          const bound = boundDatabase(tx);
          const options = {
            prepared: deliveryPreparation,
            pickupPreverification,
            ...(tagColorCodes ? { tagColorCodes } : {}),
          };
          const intakes = managedIntake
            ? managedIntake.createService(bound, options, physicalTags !== undefined)
            : new IntakeCore(bound, options);
          // Reuse the exact legacy create key: a late 024 request must resolve to
          // this same row instead of becoming a second reception.
          const created = await intakes.create(parsed.input, storeId, parsed.createKey);
          binding.intakeId = created.intake.id;
          let detail = await intakes.get(storeId, created.intake.id);
          let resultKind: IntakeSubmissionResult["resultKind"];
          if (created.replayed && (detail.intakeState !== "DRAFT"
            || !await unchangedLegacyDraft(tx, storeId, parsed.createKey, parsed.input, detail))) {
            // The legacy key/hash proves which reception was created. A changed
            // draft is recovered, not confirmed or overwritten by the old form.
            resultKind = "LEGACY_RECOVERED_CURRENT";
          } else {
            const confirmKey = `intake-submit-confirm:${createHash("sha256").update(parsed.createKey).digest("hex")}`;
            await intakes.confirm(storeId, detail.id, confirmKey);
            detail = await intakes.get(storeId, detail.id);
            resultKind = created.replayed ? "LEGACY_DRAFT_CONFIRMED" : "CREATED_AND_CONFIRMED";
          }
          if (physicalTags) await this.ports.physicalTags?.record(tx, storeId, detail.id, physicalTags, { createKey: parsed.createKey });
          const now = (await tx.query<{ at: string | Date }>("SELECT clock_timestamp() AS at")).rows[0].at;
          const result = intakeSubmissionResultSchema.parse({
            scope: "COUNTER_NATIVE", createKey: parsed.createKey, requestSha256, intakeId: detail.id,
            resultKind, snapshotKind: "RECORDED_RESULT_NOT_LIVE", intake: detail, recordedAt: new Date(now).toISOString(), replayed: false,
          });
          await tx.query(`INSERT INTO api_idempotency_keys(id,store_id,scope,idempotency_key,request_sha256,resource_type,resource_id,response_body)
            VALUES($1,$2,$3,$4,$5,'laundry_intake',$6,$7::jsonb)`,
          [randomUUID(), storeId, scope, parsed.createKey, requestSha256, detail.id, JSON.stringify(result)]);
          if (resultKind === "CREATED_AND_CONFIRMED" || resultKind === "LEGACY_DRAFT_CONFIRMED") {
            await this.ports.recordConfirmation?.(tx, storeId, detail.id);
          }
          await tx.query("RELEASE SAVEPOINT intake_submission_write");
          return result;
        } catch (error) {
          if (!legacyExists && error instanceof IntakeServiceError && !(error instanceof IntakeSubmissionError)
            && [400, 404, 409].includes(error.status) && error.code !== "IDEMPOTENCY_KEY_REUSED") {
            await tx.query("ROLLBACK TO SAVEPOINT intake_submission_write");
            await tx.query("RELEASE SAVEPOINT intake_submission_write");
            const at = (await tx.query<{ at: string | Date }>("SELECT clock_timestamp() AS at")).rows[0].at;
            const candidates = error.code === "CUSTOMER_IDENTITY_REVIEW_REQUIRED"
              ? intakeSubmissionFailureReceiptSchema.shape.error.shape.candidates.safeParse(error.details?.candidates) : null;
            const tagOverlaps = error.code === "TAG_RECENT_OVERLAP" ? intakeTagOverlapsSchema.safeParse(error.details?.tagOverlaps) : null;
            const failure = intakeSubmissionFailureReceiptSchema.parse({
              kind: "INTAKE_SUBMISSION_REJECTED", status: error.status, recordedAt: new Date(at).toISOString(),
              error: { code: error.code, message: error.message, disposition: "NOT_APPLIED", createKey: parsed.createKey, requestSha256,
                ...(candidates?.success ? { candidates: candidates.data } : {}),
                ...(tagOverlaps?.success ? { tagOverlaps: tagOverlaps.data } : {}),
              },
            });
            for (const scope of [physicalTags ? INTAKE_PHYSICAL_TAG_SUBMIT_SCOPE : SUBMIT_SCOPE, CREATE_SCOPE]) {
              // This UUID identifies the rejection receipt itself, never a fake intake.
              const receiptId = randomUUID();
              await tx.query(`INSERT INTO api_idempotency_keys(id,store_id,scope,idempotency_key,request_sha256,resource_type,resource_id,response_body)
                VALUES($1,$2,$3,$4,$5,$6,$1,$7::jsonb)`,
              [receiptId, storeId, scope, parsed.createKey, requestSha256, INTAKE_SUBMISSION_REJECTION_RESOURCE_TYPE, JSON.stringify(failure)]);
            }
            return failure;
          }
          throw error;
        }
      });
      if ("kind" in outcome) {
        // Only emit NOT_APPLIED after both rejection receipts have committed.
        throw new IntakeSubmissionError(outcome.error.code, outcome.error.message, outcome.status, "NOT_APPLIED",
          { createKey: outcome.error.createKey, requestSha256: outcome.error.requestSha256 }, submissionFailureDetails(outcome));
      }
      if (!outcome.replayed && outcome.resultKind !== "LEGACY_RECOVERED_CURRENT") {
        await this.ports.afterConfirmation?.(this.database, storeId, outcome.intakeId);
      }
      return outcome;
    } catch (error) {
      if (error instanceof IntakeSubmissionError) throw error;
      if (error instanceof IntakeServiceError) {
        throw new IntakeSubmissionError(error.code, error.message, error.status, "RETAIN", { ...binding }, error.details);
      }
      // A lost connection or a failed COMMIT cannot prove whether it committed.
      throw new IntakeSubmissionError("INTERNAL_ERROR", "접수 저장 결과를 확인하지 못했습니다. 보낸 저장 요청으로만 다시 확인해 주세요.", 500, "RETAIN", { ...binding }, undefined, error);
    }
  }
}
