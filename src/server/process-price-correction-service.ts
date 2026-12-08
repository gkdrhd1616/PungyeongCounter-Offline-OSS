// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { enrichItemTagColors } from "@/server/item-tag-color-read";
import { createHash, randomUUID } from "node:crypto";
import { appendOrderHubPaymentStates } from "@/server/orderhub-payment-state-event";
import { recomputePaymentSettlementMarks } from "@/server/payment-settlement-marks";
import { z } from "zod";
import {
  processPriceCorrectionContextSchema, processPriceCorrectionHistoryEntrySchema,
  processPriceCorrectionLineSchema, processPriceCorrectionPreviewRequestSchema,
  processPriceCorrectionPreviewSchema, processPriceCorrectionRequestSchema,
  processPriceCorrectionResultSchema, processPriceTermsSchema,
  type ProcessPriceCorrectionContext, type ProcessPriceCorrectionExpected,
  type ProcessPriceCorrectionPreview, type ProcessPriceCorrectionPreviewRequest,
  type ProcessPriceCorrectionRequest, type ProcessPriceCorrectionResult,
} from "@/domain/process-price-correction-contracts";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { readIntakeEffectivePricing } from "@/server/intake-effective-pricing";
import { PAYMENT_READ_CTES, paymentIntakeSummary, type PaymentIntakeRow } from "@/server/payment-service";
import { FIXED_COUPON_PRICE_LOCKED_DB_CODE, FIXED_COUPON_PRICE_LOCKED_MESSAGE } from "@/domain/checkout-coupon-choices";
import { itemAttributeSnapshotSchema } from "@/domain/item-option-contracts";
import { paymentTimingSchema } from "@/domain/payment-timing";

const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const SCOPE = "item.process-price-correction.v1";
const int32 = z.number().int().nonnegative().max(2_147_483_647);
const priceSnapshotSchema = z.object({
  intake: z.tuple([z.uuid(), z.string().nullable(), int32, z.number().int().min(0).max(10000),
    int32, int32, int32, z.boolean(), z.boolean()]),
  items: z.array(z.array(z.unknown()).min(14)),
}).strict();
const itemSnapshotSchema = z.object({
  id: z.uuid(), item_seq: z.number().int().positive(), item_name: z.string(),
  treatment: z.string().nullable(), color_or_features: z.string().nullable(),
  catalog_item_id: z.string().nullable(), catalog_item_name_snapshot: z.string().nullable(),
  laundry_method_id: z.string().nullable(), pricing_override_won_snapshot: int32.nullable(),
  pricing_override_source: z.enum(["MANUAL", "METHOD"]).nullable(),
  base_price_won_snapshot: int32.nullable(), surcharge_won_snapshot: int32.nullable(),
  list_price_won_snapshot: int32.nullable(), discount_won_snapshot: int32.nullable(),
  final_price_won_snapshot: int32.nullable(), price_status_snapshot: z.string().nullable(),
  price_is_starting_snapshot: z.boolean(),
  payment_timing_snapshot: paymentTimingSchema.nullable().optional(),
  attribute_snapshot: z.array(itemAttributeSnapshotSchema).max(20).optional(),
  method_price_rate_percent_snapshot: z.number().int().min(1).max(1000).optional(),
}).strict();
const planSchema = z.object({
  beforePrice: priceSnapshotSchema, afterPrice: priceSnapshotSchema,
  beforeItem: itemSnapshotSchema, afterItem: itemSnapshotSchema,
  lines: z.array(z.object({
    processLineId: z.uuid(), previousOverrideId: z.uuid().nullable(),
    before: processPriceTermsSchema, after: processPriceTermsSchema,
  }).strict()).min(1).max(11),
}).strict();
type Plan = z.infer<typeof planSchema>;
type ItemRow = {
  intake_id: string; intake_no: string; customer_id: string; customer_name: string;
  intake_version: string | number; intake_state: string; intake_cancelled_at: Date | string | null;
  item_id: string; item_name: string; item_updated_at: string; item_cancelled_at: Date | string | null;
  work_state: string; hold_state: string; custody_state: string; tag_label: string | null; price_fingerprint: string;
};
type ReadContext = {
  item: ItemRow; payment: PaymentIntakeRow; lines: ProcessPriceCorrectionContext["lines"];
  expected: ProcessPriceCorrectionExpected; blocked: string | null;
};
type ReceiptRow = {
  id: string; intake_id: string; item_id: string; customer_id: string; request_sha256: string;
  operation_key: string; after_version: number | string; quote_hash: string; result_body: unknown;
};
function fail(code: string, message: string, status = 409): never { throw new IntakeServiceError(code, message, status); }
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) fail("PROCESS_PRICE_DATA_INVALID", "가격정정 자료를 확인하지 못했습니다. 같은 요청을 보존해 주세요.", 500);
  return result.data;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
function hash(value: unknown): string { return createHash("sha256").update(canonical(value)).digest("hex"); }
function timestamp(value: string): string {
  // Do not pass through Date: PostgreSQL revisions have six fractional digits.
  const match = value.match(/^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/);
  if (!match) fail("INVALID_INPUT", "확인한 품목 시각을 다시 불러와 주세요.", 400);
  return `${match[1]}.${(match[2] ?? "").padEnd(6, "0")}Z`;
}
function normalize(input: ProcessPriceCorrectionPreviewRequest): ProcessPriceCorrectionPreviewRequest {
  return { ...input, expected: { ...input.expected, itemUpdatedAt: timestamp(input.expected.itemUpdatedAt) },
    changes: input.changes.map((line) => ({ ...line, processLineId: line.processLineId.toLowerCase() }))
      .sort((a, b) => a.processLineId.localeCompare(b.processLineId)) };
}
function translate(error: unknown): never {
  if (error instanceof IntakeServiceError) throw error;
  const code = error !== null && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (code === FIXED_COUPON_PRICE_LOCKED_DB_CODE) fail("FIXED_COUPON_PRICE_LOCKED", FIXED_COUPON_PRICE_LOCKED_MESSAGE, 409);
  if (code === "P0260") fail("PROCESS_PRICE_INVALID_CHANGE", "달라지는 공정 금액을 0원 이상으로 입력해 주세요.", 400);
  if (code === "P0261") fail("PROCESS_PRICE_STALE", "접수·품목·가격·수납 정보가 바뀌었습니다. 최신 내용을 확인해 주세요.");
  if (["P0262", "P0263", "P0264", "P7101"].includes(code)) {
    fail("PROCESS_PRICE_CONFLICT", "가격정정 검증 중 변경을 확인해 저장하지 않았습니다. 최신 내용을 확인해 주세요.");
  }
  throw error;
}
// Fixed column names only; original process identities and source facts are not editable.
function termsSql(alias: string): string {
  return `jsonb_build_object('manualPriceWon',${alias}.manual_price_won,'basePriceWon',${alias}.base_price_won,
    'surchargeWon',${alias}.surcharge_won,'listPriceWon',${alias}.list_price_won,
    'discountBasisPoints',${alias}.discount_basis_points,'discountWon',${alias}.discount_won,
    'finalPriceWon',${alias}.final_price_won,'priceStatus',${alias}.price_status,'isStartingPrice',${alias}.is_starting_price)`;
}
async function readContext(tx: QueryExecutor, storeId: string, intakeId: string, itemId: string): Promise<ReadContext> {
  const item = (await tx.query<ItemRow>(`SELECT intake.id AS intake_id,intake.intake_no,intake.customer_id,
      intake.customer_name_snapshot AS customer_name,intake.version AS intake_version,intake.intake_state,
      intake.cancelled_at AS intake_cancelled_at,item.id AS item_id,item.item_name,
      to_char(item.updated_at AT TIME ZONE 'UTC','${TIME_FORMAT}') AS item_updated_at,
      item.cancelled_at AS item_cancelled_at,item.work_state,item.hold_state,item.custody_state,
      (SELECT tag.tag_label FROM tag_assignments tag WHERE tag.store_id=item.store_id
        AND tag.laundry_item_id=item.id AND tag.released_at IS NULL ORDER BY tag.assigned_at DESC,tag.id DESC LIMIT 1) AS tag_label,
      native_payment_price_fingerprint(intake.store_id,intake.id) AS price_fingerprint
    FROM laundry_items item JOIN laundry_intakes intake ON intake.store_id=item.store_id AND intake.id=item.intake_id
    JOIN customers customer ON customer.store_id=intake.store_id AND customer.id=intake.customer_id
    WHERE item.store_id=$1::uuid AND intake.id=$2::uuid AND item.id=$3::uuid`, [storeId, intakeId, itemId])).rows[0];
  if (!item) fail("PROCESS_PRICE_ITEM_NOT_FOUND", "선택한 접수의 품목을 찾을 수 없습니다.", 404);
  const payment = (await tx.query<PaymentIntakeRow>(`${PAYMENT_READ_CTES}
    SELECT * FROM intake_facts WHERE intake_id=$2::uuid`, [storeId, intakeId, "", "", null])).rows[0];
  if (!payment) fail("PROCESS_PRICE_NOT_ALLOWED", "확정된 네이티브 접수의 공정만 정정할 수 있습니다.");
  let lines = checked(z.array(processPriceCorrectionLineSchema), (await tx.query<{ line: unknown }>(`SELECT jsonb_build_object(
      'processLineId',original.id,'lineSeq',original.line_seq,'label',original.label,'role',original.role,
      'catalogItemName',original.catalog_item_name,'laundryMethodName',original.laundry_method_name,
      'original',${termsSql("original")},'current',${termsSql("effective")},'priceRevision',effective.price_revision::text) AS line
    FROM native_item_process_lines original JOIN native_effective_item_process_lines effective
      ON effective.store_id=original.store_id AND effective.intake_id=original.intake_id
        AND effective.item_id=original.item_id AND effective.id=original.id
    WHERE original.store_id=$1::uuid AND original.intake_id=$2::uuid AND original.item_id=$3::uuid
    ORDER BY original.line_seq,original.id`, [storeId, intakeId, itemId])).rows.map((row) => row.line));
  const pricing = await readIntakeEffectivePricing(tx, storeId, intakeId);
  const group = pricing?.groups.find(candidate => candidate.activeItemIds.includes(itemId));
  if (group) lines = lines.map(line => line.role === "BASE"
    ? { ...line, productGroupPrice: { groupId: group.groupId, label: group.label } } : line);
  const blocked = item.intake_state !== "CONFIRMED" || item.intake_cancelled_at !== null
    ? "확정된 접수의 공정만 정정할 수 있습니다."
    : item.item_cancelled_at !== null ? "취소된 품목의 공정 금액은 정정할 수 없습니다."
      : lines.length === 0 ? "공정 원장이 없는 기존 품목은 이 화면에서 정정할 수 없습니다."
        : lines.every(line => line.productGroupPrice) ? "기본료는 접수 상세의 세트 기본료 확정·정정에서 처리해 주세요." : null;
  const expected = checked(processPriceCorrectionContextSchema.shape.expected, {
    intakeVersion: Number(item.intake_version), itemUpdatedAt: item.item_updated_at,
    priceFingerprint: item.price_fingerprint, paymentLedgerRevision: payment.ledger_revision,
  });
  return { item, payment, lines, blocked, expected };
}
function assertExpected(context: ReadContext, expected: ProcessPriceCorrectionExpected): void {
  if (canonical(context.expected) !== canonical(expected)) {
    fail("PROCESS_PRICE_STALE", "접수·품목·가격·수납 정보가 바뀌었습니다. 최신 내용을 확인해 주세요.");
  }
  if (context.blocked) fail("PROCESS_PRICE_NOT_ALLOWED", context.blocked);
  if (expected.intakeVersion >= Number.MAX_SAFE_INTEGER) fail("PROCESS_PRICE_LIMIT", "접수 버전이 지원 범위를 벗어납니다.", 400);
}

export class ProcessPriceCorrectionService {
  constructor(private readonly database: LaundryDatabase) {}

  async getContext(storeId: string, intakeId: string, itemId: string): Promise<ProcessPriceCorrectionContext> {
    storeId = z.uuid().parse(storeId).toLowerCase(); intakeId = z.uuid().parse(intakeId).toLowerCase(); itemId = z.uuid().parse(itemId).toLowerCase();
    return this.database.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const context = await readContext(tx, storeId, intakeId, itemId);
      const history = checked(z.array(processPriceCorrectionHistoryEntrySchema), (await tx.query<{ entry: unknown }>(`SELECT jsonb_build_object(
          'correctionId',correction.id,'version',correction.after_version,'recordedAt',
          to_char(correction.recorded_at AT TIME ZONE 'UTC','${TIME_FORMAT}'),'reason',correction.reason,
          'beforeTotalWon',correction.before_price->'intake'->>6,'afterTotalWon',correction.after_price->'intake'->>6,
          'lines',(SELECT jsonb_agg(jsonb_build_object('processLineId',original.id,'label',original.label,
            'before',planned.value->'before','after',planned.value->'after') ORDER BY original.line_seq,original.id)
            FROM jsonb_array_elements(correction.planned_lines) planned(value)
            JOIN native_item_process_lines original ON original.id=(planned.value->>'processLineId')::uuid
              AND original.store_id=correction.store_id AND original.intake_id=correction.intake_id AND original.item_id=correction.item_id)) AS entry
        FROM native_intake_process_price_corrections correction
        WHERE correction.store_id=$1::uuid AND correction.intake_id=$2::uuid AND correction.item_id=$3::uuid
          AND correction.customer_id=$4::uuid ORDER BY correction.after_version DESC,correction.id DESC`,
      [storeId, intakeId, itemId, context.item.customer_id])).rows.map((row) => row.entry));
      const colors = await enrichItemTagColors(tx, storeId, [{ itemId, tagLabel: context.item.tag_label }]);
      return checked(processPriceCorrectionContextSchema, {
        scope: "COUNTER_NATIVE", readOnly: true,
        intake: { id: intakeId, intakeNo: context.item.intake_no, customerName: context.item.customer_name },
        item: { id: itemId, itemName: context.item.item_name, tagLabel: context.item.tag_label, tagColorCode: colors.get(itemId),
          workState: context.item.work_state, holdState: context.item.hold_state, custodyState: context.item.custody_state },
        expected: context.expected, lines: context.lines, history, payment: paymentIntakeSummary(context.payment),
        canCorrect: context.blocked === null, blockedReason: context.blocked,
      });
    });
  }

  private async quote(tx: QueryExecutor, storeId: string, intakeId: string, itemId: string,
    input: ProcessPriceCorrectionPreviewRequest): Promise<{ context: ReadContext; plan: Plan; preview: ProcessPriceCorrectionPreview }> {
    const context = await readContext(tx, storeId, intakeId, itemId);
    assertExpected(context, input.expected);
    if (input.changes.some((change) => !context.lines.some((line) => line.processLineId === change.processLineId && !line.productGroupPrice))) {
      fail("PROCESS_PRICE_INVALID_CHANGE", "세트 기본료는 별도 세트 가격 정정에서 처리하고 추가 공정만 선택해 주세요.", 400);
    }
    const plan = checked(planSchema, (await tx.query<{ plan: unknown }>(
      "SELECT native_process_price_correction_plan($1::uuid,$2::uuid,$3::uuid,$4::jsonb) AS plan",
      [storeId, intakeId, itemId, JSON.stringify(input.changes)])).rows[0]?.plan);
    if (plan.beforePrice.intake[0] !== intakeId || plan.afterPrice.intake[0] !== intakeId
      || plan.beforeItem.id !== itemId || plan.afterItem.id !== itemId
      || String(plan.beforePrice.intake[6]) !== context.payment.total_won
      || plan.lines.some((line) => !input.changes.some((change) => change.processLineId === line.processLineId))) {
      fail("PROCESS_PRICE_DATA_INVALID", "가격정정 계획을 확인하지 못했습니다.", 500);
    }
    // The DB owns charge/discount calculations. Reuse the payment module solely
    // to describe the reference balance; never create a collection/refund here.
    const paymentBefore = paymentIntakeSummary(context.payment);
    const paymentAfter = paymentIntakeSummary({ ...context.payment, total_won: String(plan.afterPrice.intake[6]),
      pricing_complete: plan.afterPrice.intake[7], pricing_has_starting_price: plan.afterPrice.intake[8],
      no_charge_confirmed: context.payment.no_charge_confirmed === true && hash(plan.beforePrice) === hash(plan.afterPrice) });
    const facts = {
      scope: "COUNTER_NATIVE", readOnly: true, intakeId, itemId, input,
      lines: plan.lines.map((line) => ({ processLineId: line.processLineId,
        label: context.lines.find((original) => original.processLineId === line.processLineId)!.label,
        before: line.before, after: line.after })),
      beforeTotalWon: String(plan.beforePrice.intake[6]), afterTotalWon: String(plan.afterPrice.intake[6]), paymentBefore, paymentAfter,
    };
    const quoteHash = hash({ scope: SCOPE, storeId, facts, plan });
    return { context, plan, preview: checked(processPriceCorrectionPreviewSchema, { ...facts, quoteHash }) };
  }

  async preview(storeId: string, intakeId: string, itemId: string, request: ProcessPriceCorrectionPreviewRequest): Promise<ProcessPriceCorrectionPreview> {
    storeId = z.uuid().parse(storeId).toLowerCase(); intakeId = z.uuid().parse(intakeId).toLowerCase(); itemId = z.uuid().parse(itemId).toLowerCase();
    const input = normalize(processPriceCorrectionPreviewRequestSchema.parse(request));
    try {
      return await this.database.transaction(async (tx) => {
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
        return (await this.quote(tx, storeId, intakeId, itemId, input)).preview;
      });
    } catch (error) { translate(error); }
  }

  async save(storeId: string, intakeId: string, itemId: string, request: ProcessPriceCorrectionRequest): Promise<ProcessPriceCorrectionResult> {
    storeId = z.uuid().parse(storeId).toLowerCase(); intakeId = z.uuid().parse(intakeId).toLowerCase(); itemId = z.uuid().parse(itemId).toLowerCase();
    const parsed = processPriceCorrectionRequestSchema.parse(request);
    const input = normalize({ expected: parsed.expected, changes: parsed.changes, reason: parsed.reason });
    const requestHash = hash({ storeId, intakeId, itemId, ...input, operationKey: parsed.operationKey, quoteHash: parsed.quoteHash });
    try {
      return await this.database.transaction(async (tx) => {
        const store = await tx.query<{ id: string }>("SELECT id FROM stores WHERE id=$1::uuid FOR UPDATE", [storeId]);
        if (!store.rows[0]) fail("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
        // The immutable result wins over later corrections, payment or work.
        const prior = (await tx.query<ReceiptRow>(`SELECT id,intake_id,item_id,customer_id,operation_key,
          request_sha256,quote_hash,after_version,result_body FROM native_intake_process_price_corrections
          WHERE store_id=$1::uuid AND operation_key=$2::text`, [storeId, parsed.operationKey])).rows[0];
        if (prior) {
          if (prior.request_sha256 !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "같은 요청 번호를 다른 가격정정에 사용할 수 없습니다.");
          const saved = checked(processPriceCorrectionResultSchema, prior.result_body);
          if (prior.intake_id !== intakeId || prior.item_id !== itemId || prior.operation_key !== parsed.operationKey
            || prior.quote_hash !== parsed.quoteHash || Number(prior.after_version) !== input.expected.intakeVersion + 1
            || saved.correctionId !== prior.id || saved.intakeId !== intakeId || saved.itemId !== itemId
            || saved.operationKey !== parsed.operationKey || saved.version !== Number(prior.after_version) || saved.replayed) {
            fail("PROCESS_PRICE_DATA_INVALID", "기존 가격정정 결과를 확인하지 못했습니다. 같은 요청을 보존해 주세요.", 500);
          }
          const owned = await tx.query<{ id: string }>(`SELECT item.id FROM laundry_items item
            JOIN laundry_intakes intake ON intake.store_id=item.store_id AND intake.id=item.intake_id
            JOIN customers customer ON customer.store_id=intake.store_id AND customer.id=intake.customer_id
            WHERE item.store_id=$1::uuid AND intake.id=$2::uuid AND item.id=$3::uuid AND intake.customer_id=$4::uuid`,
          [storeId, intakeId, itemId, prior.customer_id]);
          if (!owned.rows[0]) fail("PROCESS_PRICE_DATA_INVALID", "기존 가격정정 대상의 귀속을 확인하지 못했습니다.", 500);
          return { ...saved, replayed: true };
        }
        await tx.query("SELECT id FROM laundry_intakes WHERE store_id=$1::uuid AND id=$2::uuid FOR UPDATE", [storeId, intakeId]);
        await tx.query("SELECT id FROM laundry_items WHERE store_id=$1::uuid AND intake_id=$2::uuid ORDER BY id FOR UPDATE", [storeId, intakeId]);
        const { context, plan, preview } = await this.quote(tx, storeId, intakeId, itemId, input);
        if (preview.quoteHash !== parsed.quoteHash) fail("PROCESS_PRICE_QUOTE_STALE", "미리보기 이후 가격정정 근거가 바뀌었습니다. 다시 확인해 주세요.");
        const times = (await tx.query<{ item_updated_at: string; recorded_at: string }>(`SELECT
          to_char(GREATEST(clock_timestamp(),updated_at+interval '1 microsecond') AT TIME ZONE 'UTC','${TIME_FORMAT}') AS item_updated_at,
          to_char(clock_timestamp() AT TIME ZONE 'UTC','${TIME_FORMAT}') AS recorded_at
          FROM laundry_items WHERE store_id=$1::uuid AND intake_id=$2::uuid AND id=$3::uuid`, [storeId, intakeId, itemId])).rows[0];
        const result = checked(processPriceCorrectionResultSchema, {
          scope: "COUNTER_NATIVE", correctionId: randomUUID(), operationKey: parsed.operationKey, intakeId, itemId,
          version: input.expected.intakeVersion + 1, itemUpdatedAt: times?.item_updated_at, recordedAt: times?.recorded_at,
          beforeTotalWon: preview.beforeTotalWon, afterTotalWon: preview.afterTotalWon, replayed: false,
        });
        await tx.query(`INSERT INTO native_intake_process_price_corrections
          (id,store_id,intake_id,item_id,customer_id,operation_key,request_sha256,quote_hash,expected_payment_ledger_revision,
           before_version,after_version,before_price,after_price,before_item,after_item,planned_lines,result_body,reason,actor_role,recorded_at)
          VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,
            $14::jsonb,$15::jsonb,$16::jsonb,$17::jsonb,$18,'LOCAL_API',$19::timestamptz)`,
        [result.correctionId, storeId, intakeId, itemId, context.item.customer_id, parsed.operationKey, requestHash, preview.quoteHash,
          input.expected.paymentLedgerRevision, input.expected.intakeVersion, result.version,
          JSON.stringify(plan.beforePrice), JSON.stringify(plan.afterPrice), JSON.stringify(plan.beforeItem), JSON.stringify(plan.afterItem),
          JSON.stringify(plan.lines), JSON.stringify(result), input.reason, result.recordedAt]);
        for (const line of plan.lines) {
          await tx.query(`INSERT INTO native_item_process_price_overrides
            (id,store_id,intake_id,item_id,process_line_id,correction_id,previous_override_id,before_terms,after_terms,recorded_at)
            VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::uuid,$7::uuid,$8::jsonb,$9::jsonb,$10::timestamptz)`,
          [randomUUID(), storeId, intakeId, itemId, line.processLineId, result.correctionId, line.previousOverrideId,
            JSON.stringify(line.before), JSON.stringify(line.after), result.recordedAt]);
        }
        const after = plan.afterItem;
        const updated = await tx.query<{ item_updated_at: string }>(`UPDATE laundry_items SET
          pricing_override_won_snapshot=$4,pricing_override_source=$5,base_price_won_snapshot=$6,surcharge_won_snapshot=$7,
          list_price_won_snapshot=$8,discount_won_snapshot=$9,final_price_won_snapshot=$10,
          price_status_snapshot=$11,price_is_starting_snapshot=$12,updated_at=$13::timestamptz
          WHERE store_id=$1::uuid AND intake_id=$2::uuid AND id=$3::uuid
          RETURNING to_char(updated_at AT TIME ZONE 'UTC','${TIME_FORMAT}') AS item_updated_at`,
        [storeId, intakeId, itemId, after.pricing_override_won_snapshot, after.pricing_override_source,
          after.base_price_won_snapshot, after.surcharge_won_snapshot, after.list_price_won_snapshot,
          after.discount_won_snapshot, after.final_price_won_snapshot, after.price_status_snapshot, after.price_is_starting_snapshot, result.itemUpdatedAt]);
        const intake = await tx.query<{ version: number | string }>(`UPDATE laundry_intakes SET
          subtotal_won=$3,discount_won=$4,total_won=$5,pricing_complete=$6,pricing_has_starting_price=$7,
          version=$8,updated_at=$9::timestamptz WHERE store_id=$1::uuid AND id=$2::uuid RETURNING version`,
        [storeId, intakeId, plan.afterPrice.intake[2], plan.afterPrice.intake[4], plan.afterPrice.intake[6],
          plan.afterPrice.intake[7], plan.afterPrice.intake[8], result.version, result.recordedAt]);
        if (updated.rows[0]?.item_updated_at !== result.itemUpdatedAt || Number(intake.rows[0]?.version) !== result.version) {
          fail("PROCESS_PRICE_DATA_INVALID", "가격정정 결과를 확인하지 못했습니다.", 500);
        }
        await tx.query(`INSERT INTO status_events (id,store_id,intake_id,laundry_item_id,event_type,idempotency_key,
          before_state,after_state,reason,actor_role,occurred_at)
          VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'PROCESS_PRICE_CORRECTED',$5,$6::jsonb,$7::jsonb,$8,'LOCAL_API',$9::timestamptz)`,
        [randomUUID(), storeId, intakeId, itemId, `${SCOPE}:${parsed.operationKey}`,
          JSON.stringify({ intakeVersion: input.expected.intakeVersion, totalWon: result.beforeTotalWon }),
          JSON.stringify({ correctionId: result.correctionId, intakeVersion: result.version, totalWon: result.afterTotalWon }),
          input.reason, result.recordedAt]);
        // F5: an OrderHub-linked intake reports its payment state after this charge change, in this same transaction.
        await appendOrderHubPaymentStates(tx, storeId, [intakeId], "CHARGE_CHANGED");
        // item 1: the intake's settlement mark, last write of this transaction under its store lock.
        await recomputePaymentSettlementMarks(tx, storeId, [intakeId]);
        return result;
      });
    } catch (error) { translate(error); }
  }
}
