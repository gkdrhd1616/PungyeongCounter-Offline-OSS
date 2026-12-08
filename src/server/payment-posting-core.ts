// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { enrichItemTagColors } from "@/server/item-tag-color-read";
import { createHash, randomUUID } from "node:crypto";
import {
  FIRST_PAYMENT_CONFIRMATION, PAYMENT_RECORDING_BOUNDARY, paymentPostingContextSchema,
  paymentPostingRequestSchema, paymentPostingResultSchema,
  type PaymentOriginal, type PaymentPostingContext, type PaymentPostingIntake,
  type PaymentPostingRequest, type PaymentPostingResult,
} from "@/domain/payment-posting-contracts";
import {
  canonicalizePaymentOperation,
  hashPaymentOperation,
} from "@/domain/payment-operation-idempotency";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { PAYMENT_READ_CTES, paymentIntakeSummary, type PaymentIntakeRow } from "@/server/payment-service";
import { PaymentChargeBasisService } from "@/server/payment-charge-basis-service";
import { openPriceReceiptBlockers } from "@/domain/payment-charge-basis-contracts";
import {
  paymentReflectionHoldChargeBasisSnapshot, type PaymentReflectionHoldChargeBasisSnapshot,
} from "@/domain/payment-reflection-hold-contracts";
import { recomputePaymentSettlementMarks } from "./payment-settlement-marks";
import { GARMENT_SPLIT_ALGORITHM, garmentOutstanding, garmentOutstandingTotal } from "@/domain/garment-sheet/money";
import {
  garmentLedgerReady, garmentServiceError, insertGarmentItemAllocations, planGarmentPaymentRows, planGarmentReversalRows,
  readGarmentLedgerBasis, type GarmentItemAllocationRow, type GarmentLedgerBasis,
} from "@/server/garment-sheet-ledger";
import type { PaymentGarmentLedger } from "@/domain/payment-posting-contracts";
import { applyCheckoutDiscount, checkoutDiscountDatabaseError, readCheckoutDiscountItems } from "@/server/checkout-discount-posting";

function isConfirmedPortion(input: PaymentPostingRequest): boolean {
  return "chargeBasisMode" in input && input.chargeBasisMode === "CONFIRMED_PORTION";
}

function fail(code: string, message: string, status = 409): never {
  throw new IntakeServiceError(code, message, status);
}
function iso(value: string | Date): string { return new Date(value).toISOString(); }
function garmentLedgerView(basis: GarmentLedgerBasis): PaymentGarmentLedger {
  if (basis.status === "UNAVAILABLE") {
    return { basis: "INTAKE_LEVEL_ONLY", algorithm: GARMENT_SPLIT_ALGORITHM, intakeLevelNetWon: basis.intakeLevelNetWon.toString(),
      determinedOutstandingWon: "0", outstandingStatus: "NO_GARMENT_BASIS", unallocatedFeeWon: "0", allDetermined: false, garments: [] };
  }
  // INTAKE_LEVEL_MONEY (at f530a677): while the intake holds intake-level money a garment's outstanding is
  // unknown and never shown as a number.
  const garments = basis.states.map((state) => {
    const outstanding = garmentOutstanding(state, basis.intakeLevelNetWon);
    return { itemId: state.itemId, itemSeq: state.itemSeq, state: state.state,
      dueWon: state.dueWon === null ? null : state.dueWon.toString(), paidNetWon: state.paidNetWon.toString(),
      outstandingWon: outstanding.outstandingWon === null ? null : outstanding.outstandingWon.toString(),
      outstandingStatus: outstanding.status,
      undeterminedReasons: [...(basis.reasons.get(state.itemId) ?? [])] };
  });
  const total = garmentOutstandingTotal(basis.states, basis.intakeLevelNetWon);
  return { basis: "GARMENT", algorithm: GARMENT_SPLIT_ALGORITHM, intakeLevelNetWon: basis.intakeLevelNetWon.toString(),
    determinedOutstandingWon: total.determinedOutstandingWon === null ? null : total.determinedOutstandingWon.toString(),
    outstandingStatus: total.status,
    unallocatedFeeWon: basis.split.unallocatedFeeWon.toString(), allDetermined: basis.split.allDetermined, garments };
}
function sum(rows: Array<{ amountWon: string }>): bigint { return rows.reduce((total, row) => total + BigInt(row.amountWon), 0n); }
type ContextRow = PaymentIntakeRow & {
  intake_version: string; price_fingerprint: string; ledger_revision: string;
  history_confirmed: boolean; items: PaymentPostingIntake["items"];
};
type ReceiptRow = {
  id: string; operation_key: string; request_sha256: string;
  operation_kind: PaymentPostingResult["operationKind"]; amount_won: string;
  occurred_at: Date | string; recorded_at: Date | string; intake_ids: string[];
  charge_basis_mode?: string | null; confirmed_portion?: PaymentPostingResult["confirmedPortion"] | null;
};
type OriginalConfirmedChargeIdentityRow = {
  id: string;
  confirmed_charge_snapshot_won: string | null;
  confirmed_charge_fingerprint_snapshot: string | null;
  charge_basis_mode?: string | null;
  confirmed_charge_basis_version?: number | null;
  confirmed_charge_basis_snapshot?: PaymentReflectionHoldChargeBasisSnapshot | null;
};
const RECEIPT_SQL = `SELECT h.id,h.operation_key,h.request_sha256,h.operation_kind,h.amount_won::text,
  h.occurred_at,h.recorded_at,to_jsonb(h)->>'charge_basis_mode' AS charge_basis_mode,
  (SELECT jsonb_build_object('intakeId',a.intake_id,'chargeBasisFingerprint',a.confirmed_charge_fingerprint_snapshot)
    FROM native_payment_allocations a WHERE a.store_id=h.store_id AND a.payment_id=h.id AND a.customer_id=h.customer_id
      AND to_jsonb(h)->>'charge_basis_mode'='CONFIRMED_PORTION' ORDER BY a.id LIMIT 1) AS confirmed_portion,
  ARRAY(SELECT DISTINCT a.intake_id::text FROM native_payment_allocations a
    WHERE a.store_id=h.store_id AND a.payment_id=h.id AND a.customer_id=h.customer_id ORDER BY a.intake_id::text) AS intake_ids
  FROM native_payment_headers h WHERE h.store_id=$1::uuid AND h.operation_key=$2::text`;
// 세탁물 시트 2단계: an original allocation's garment rows (only when it has any, so legacy originals read as before).
const ORIGINAL_ITEM_ALLOCATIONS_SQL = `||CASE WHEN EXISTS(SELECT 1 FROM native_payment_item_allocations x WHERE x.store_id=a.store_id AND x.payment_allocation_id=a.id)
            THEN jsonb_build_object('itemAllocations',(SELECT jsonb_agg(jsonb_build_object('itemAllocationId',x.id,'itemId',x.item_id,
              'amountWon',x.amount_won::text,'remainingWon',(x.amount_won-COALESCE((SELECT SUM(r.amount_won) FROM native_payment_item_allocations r
                WHERE r.store_id=x.store_id AND r.original_item_allocation_id=x.id),0))::text) ORDER BY item.item_seq,x.id)
              FROM native_payment_item_allocations x JOIN laundry_items item ON item.store_id=x.store_id AND item.intake_id=x.intake_id AND item.id=x.item_id
              WHERE x.store_id=a.store_id AND x.payment_allocation_id=a.id)) ELSE '{}'::jsonb END`;
function receipt(row: ReceiptRow, replayed: boolean): PaymentPostingResult {
  return paymentPostingResultSchema.parse({ scope: "COUNTER_NATIVE", operationKey: row.operation_key,
    paymentId: row.id, operationKind: row.operation_kind, amountWon: row.amount_won,
    occurredAt: iso(row.occurred_at), recordedAt: iso(row.recorded_at), intakeIds: row.intake_ids, replayed,
    ...(row.charge_basis_mode === "CONFIRMED_PORTION" ? {
      chargeBasisMode: row.charge_basis_mode, confirmedPortion: row.confirmed_portion,
    } : {}) });
}

export class PaymentPostingCore {
  constructor(private readonly database: LaundryDatabase) {}

  private async capabilities(tx: QueryExecutor): Promise<NonNullable<PaymentPostingContext["capabilities"]>> {
    const result = await tx.query<{ confirmed_ready: boolean; hold_ready: boolean }>(
      `SELECT to_regprocedure('validate_native_confirmed_portion_payment(uuid,uuid)') IS NOT NULL AS confirmed_ready,
        to_regclass('public.native_payment_reflection_holds') IS NOT NULL AS hold_ready`);
    return { confirmedPortion: { supported: true, enabled: true,
      ready: result.rows[0]?.confirmed_ready === true && result.rows[0]?.hold_ready === true },
      reflectionHold: { supported: true, enabled: true, ready: result.rows[0]?.hold_ready === true } };
  }

  private async assertReady(tx: QueryExecutor, storeId: string): Promise<void> {
    const result = await tx.query<{ store_exists: boolean; ready: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM stores WHERE id=$1::uuid) AS store_exists,
       to_regprocedure('native_payment_price_fingerprint(uuid,uuid)') IS NOT NULL AS ready`, [storeId]);
    if (!result.rows[0]?.store_exists) fail("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
    if (!result.rows[0].ready) fail("PAYMENT_POSTING_NOT_READY", "결제 기록 준비가 필요합니다.", 503);
  }

  private async context(tx: QueryExecutor, storeId: string, intakeId: string, options: { garments?: boolean } = {}): Promise<PaymentPostingContext> {
    const anchor = await tx.query<{ customer_id: string; name: string; phone_normalized: string | null }>(
      `SELECT c.id AS customer_id,c.name,c.phone_normalized FROM laundry_intakes i
       JOIN customers c ON c.id=i.customer_id AND c.store_id=i.store_id
       WHERE i.store_id=$1::uuid AND i.id=$2::uuid AND i.intake_state IN ('CONFIRMED','CANCELLED')`, [storeId, intakeId]);
    const customer = anchor.rows[0];
    if (!customer) fail("PAYMENT_TARGET_NOT_FOUND", "결제 대상 접수를 찾을 수 없습니다.", 404);
    const facts = await tx.query<ContextRow>(`${PAYMENT_READ_CTES}
      SELECT f.*,i.version::text AS intake_version,native_payment_price_fingerprint(i.store_id,i.id) AS price_fingerprint,
        (SELECT COUNT(*)::text FROM valid_allocations a WHERE a.intake_id=i.id AND a.customer_id=i.customer_id) AS ledger_revision,
        EXISTS(SELECT 1 FROM valid_allocations a WHERE a.intake_id=i.id AND a.customer_id=i.customer_id
          AND a.operation_kind='PAYMENT' AND a.first_record_confirmation->'confirmedNoUnrecordedHistory'='true'::jsonb) AS history_confirmed,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('itemId',item.id,'itemName',item.item_name,'tagLabel',
          (SELECT tag.tag_label FROM tag_assignments tag WHERE tag.store_id=item.store_id
           AND tag.laundry_item_id=item.id AND tag.released_at IS NULL ORDER BY tag.assigned_at DESC,tag.id LIMIT 1)) ORDER BY item.item_seq,item.id)
          FROM laundry_items item WHERE item.store_id=i.store_id AND item.intake_id=i.id AND item.cancelled_at IS NULL),'[]'::jsonb) AS items
      FROM intake_facts f JOIN laundry_intakes i ON i.store_id=$1::uuid AND i.id=f.intake_id AND i.customer_id=f.customer_id
      WHERE f.customer_id=$6::uuid ORDER BY f.created_at,f.intake_id`, [storeId, null, "", "", null, customer.customer_id]);
    const intakes = facts.rows.map((row): PaymentPostingIntake => {
      const summary = paymentIntakeSummary(row);
      let blocked: string | null = null;
      if (summary.intakeState !== "CONFIRMED") blocked = "취소된 접수에는 수납을 추가할 수 없습니다.";
      else if (!summary.pricingComplete || summary.pricingHasStartingPrice || summary.pricingSnapshotChanged) blocked = "확정 가격과 기존 기록을 먼저 확인해 주세요.";
      else if (BigInt(summary.netRecordedWon) < 0n || BigInt(summary.netRecordedWon) > BigInt(summary.totalWon)) blocked = "기존 결제 내역을 대사해야 합니다.";
      else if (summary.paymentCount > 0 && !row.history_confirmed) blocked = "이전 미기록 내역의 별도 대사가 필요합니다. 확인을 억지로 체크하지 마세요.";
      else if (BigInt(summary.totalWon) <= BigInt(summary.netRecordedWon)) blocked = "추가로 기록할 수납 잔액이 없습니다.";
      return { summary, intakeVersion: row.intake_version, priceFingerprint: row.price_fingerprint,
        ledgerRevision: row.ledger_revision, canReceivePayment: blocked === null, paymentBlockedReason: blocked,
        firstRecordConfirmationRequired: summary.paymentCount === 0,
        legacyDifferenceReasonRequired: summary.paymentCount === 0 && summary.legacyPaymentState !== "UNPAID",
        historyCoverageConfirmed: row.history_confirmed, items: row.items };
    });
    // 세탁물 시트 2단계: the per-garment quote of each CONFIRMED intake (read-only; existing fields unchanged).
    const garmentReady = await garmentLedgerReady(tx);
    if (options.garments && garmentReady) {
      for (const intake of intakes) {
        // Only the intakes that can still take money (and the anchor): a settled history needs no per-garment quote.
        if (intake.summary.intakeState !== "CONFIRMED" || (intake.summary.intakeId !== intakeId
          && BigInt(intake.summary.totalWon) <= BigInt(intake.summary.netRecordedWon))) continue;
        intake.garmentLedger = garmentLedgerView(await readGarmentLedgerBasis(tx, storeId, intake.summary.intakeId));
        // 결제 팝업 직원 할인: what the popup may preview per garment (read only).
        intake.checkoutDiscountItems = await readCheckoutDiscountItems(tx, storeId, intake.summary.intakeId);
      }
    }
    const capabilities = await this.capabilities(tx);
    const anchorIntake = intakes.find((entry) => entry.summary.intakeId === intakeId);
    if (capabilities.confirmedPortion.ready && anchorIntake) {
      const basis = await new PaymentChargeBasisService(this.database).readForIntake(tx, storeId, intakeId, { includeCancelled: true });
      // D④ (11-29): before the price is final, the money actually received is recorded
      // as received in full; the confirmed-charge cap and the 'net exceeds confirmed' blocker apply only to a final price.
      // (가),: nor, on a consistent basis, does a plain 부터 item price's snapshot
      // review or an item price with no price at all (openPriceReceiptBlockers).
      const priceOpen = basis.hasUndecidedPrice || basis.hasStartingPrice;
      const blockers = (priceOpen ? openPriceReceiptBlockers(basis.blockedReasons) : basis.blockedReasons)
        .filter((reason) => !(reason === "PAYMENT_HISTORY_UNCONFIRMED" && basis.paymentCount === 0));
      let blocked: string | null = null;
      if (anchorIntake.summary.intakeState !== "CONFIRMED") blocked = "취소된 접수에는 수납을 추가할 수 없습니다.";
      else if (blockers.length || anchorIntake.summary.pricingSnapshotChanged) blocked = "확정 금액이나 이전 수납 내역을 먼저 확인해 주세요.";
      else if (basis.fullPriceFingerprint !== anchorIntake.priceFingerprint || basis.ledgerRevision !== anchorIntake.ledgerRevision) blocked = "가격·수납 자료가 달라졌습니다. 최신 내용을 확인해 주세요.";
      else if (!priceOpen && BigInt(basis.arithmeticRemainingWon) <= 0n) blocked = "현재 확정된 금액 중 더 기록할 수납액이 없습니다.";
      anchorIntake.confirmedPortion = { basis, canReceivePayment: blocked === null, paymentBlockedReason: blocked };
    }
    const originals = await tx.query<{ value: PaymentOriginal }>(
      `SELECT jsonb_build_object('paymentId',h.id,'actorRole',h.actor_role,'occurredAt',h.occurred_at,'amountWon',h.amount_won::text,
        'remainingWon',(h.amount_won-COALESCE((SELECT SUM(r.amount_won) FROM native_payment_headers r
          WHERE r.store_id=h.store_id AND r.customer_id=h.customer_id AND r.original_payment_id=h.id),0))::text,
        'revision',(SELECT COUNT(*)::text FROM native_payment_headers r WHERE r.store_id=h.store_id AND r.customer_id=h.customer_id AND r.original_payment_id=h.id),
        'tenders',COALESCE((SELECT jsonb_agg(jsonb_build_object('tenderId',t.id,'method',t.method,'amountWon',t.amount_won::text,
          'remainingWon',(t.amount_won-COALESCE((SELECT SUM(rt.amount_won) FROM native_payment_tenders rt
            JOIN native_payment_headers rh ON rh.id=rt.payment_id AND rh.store_id=rt.store_id AND rh.customer_id=h.customer_id
            WHERE rt.store_id=t.store_id AND rt.original_tender_id=t.id AND rh.original_payment_id=h.id),0))::text) ORDER BY t.id)
          FROM native_payment_tenders t WHERE t.store_id=h.store_id AND t.payment_id=h.id),'[]'::jsonb),
        'allocations',COALESCE((SELECT jsonb_agg(jsonb_build_object('allocationId',a.id,'intakeId',a.intake_id,'intakeNo',i.intake_no,
          'amountWon',a.amount_won::text,'remainingWon',(a.amount_won-COALESCE((SELECT SUM(ra.amount_won) FROM native_payment_allocations ra
            JOIN native_payment_headers rh ON rh.id=ra.payment_id AND rh.store_id=ra.store_id AND rh.customer_id=ra.customer_id
            WHERE ra.store_id=a.store_id AND ra.customer_id=a.customer_id AND ra.original_allocation_id=a.id AND rh.original_payment_id=h.id),0))::text,
          'intakeVersionSnapshot',a.intake_version_snapshot::text,'chargeTotalSnapshotWon',a.charge_total_snapshot_won::text,
          'priceFingerprintSnapshot',a.price_fingerprint_snapshot)
          ${garmentReady ? ORIGINAL_ITEM_ALLOCATIONS_SQL : ""} ORDER BY a.id)
          FROM native_payment_allocations a JOIN laundry_intakes i ON i.store_id=a.store_id AND i.id=a.intake_id AND i.customer_id=a.customer_id
          WHERE a.store_id=h.store_id AND a.payment_id=h.id AND a.customer_id=h.customer_id),'[]'::jsonb)) AS value
       FROM native_payment_headers h JOIN customers c ON c.store_id=h.store_id AND c.id=h.customer_id
       WHERE h.store_id=$1::uuid AND h.customer_id=$2::uuid AND h.operation_kind='PAYMENT'
       ORDER BY h.occurred_at,h.id`, [storeId, customer.customer_id]);
    return paymentPostingContextSchema.parse({ scope: "COUNTER_NATIVE", readOnly: true, anchorIntakeId: intakeId,
      customer: { customerId: customer.customer_id, name: customer.name, fullPhone: customer.phone_normalized,
        identityFingerprint: createHash("sha256").update(canonicalizePaymentOperation([customer.customer_id,customer.name,customer.phone_normalized])).digest("hex") }, intakes,
      originals: originals.rows.map(({ value }) => ({ ...value, occurredAt: iso(value.occurredAt) })),
      firstRecordConfirmationText: FIRST_PAYMENT_CONFIRMATION, recordingBoundaryText: PAYMENT_RECORDING_BOUNDARY, capabilities });
  }

  async getContext(storeId: string, intakeId: string): Promise<PaymentPostingContext> {
    return this.database.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await this.assertReady(tx, storeId);
      const context = await this.context(tx, storeId, intakeId, { garments: true });
      const items = context.intakes.flatMap(intake => intake.items);
      const colors = await enrichItemTagColors(tx, storeId, items);
      for (const item of items) item.tagColorCode = colors.get(item.itemId);
      return context;
    });
  }

  async post(storeId: string, raw: PaymentPostingRequest): Promise<PaymentPostingResult> {
    const input = paymentPostingRequestSchema.parse(raw);
    const hash = hashPaymentOperation(input);
    // All failures below occur before COMMIT; an uncertain transport error must
    // retain the exact request/key and retry it, never invent another payment.
    return this.database.transaction(async (tx) => {
      await this.assertReady(tx, storeId);
      await tx.query("SELECT id FROM stores WHERE id=$1::uuid FOR UPDATE", [storeId]);
      const previous = (await tx.query<ReceiptRow>(RECEIPT_SQL, [storeId, input.operationKey])).rows[0];
      if (previous) {
        if (previous.request_sha256 !== hash) fail("IDEMPOTENCY_KEY_REUSED", "이 요청 번호로 다른 내용이 이미 기록되었습니다. 기존 기록을 확인해 주세요.");
        return receipt(previous, true);
      }
      if (isConfirmedPortion(input) && !(await this.capabilities(tx)).confirmedPortion.ready) {
        fail("PAYMENT_CONFIRMED_PORTION_NOT_READY", "확정분 수납 기록 준비가 필요합니다. 보낸 저장 요청을 보관해 주세요.", 503);
      }
      const holdLedger = await tx.query<{ ready: boolean }>(
        "SELECT to_regclass('public.native_payment_reflection_holds') IS NOT NULL AS ready",
      );
      if (holdLedger.rows[0]?.ready) {
        const unresolvedHold = await tx.query<{ id: string }>(
          `SELECT id
             FROM native_payment_reflection_holds
            WHERE store_id=$1::uuid
              AND payment_operation_key=$2::text`,
          [storeId, input.operationKey],
        );
        if (unresolvedHold.rows[0]) {
          fail(
            "PAYMENT_HOLD_RESOLUTION_REQUIRED",
            "이미 외부 결제 반영 대기 기록이 있습니다. 같은 요청을 새 수납으로 다시 기록하지 말고 반영 대기 내역을 확인해 주세요.",
          );
        }
      }
      const amount = BigInt(input.amountWon);
      if (sum(input.tenders) !== amount || sum(input.allocations) !== amount) fail("PAYMENT_SUM_MISMATCH", "총액·결제수단·접수별 배분 합계가 같아야 합니다.", 400);
      const duplicateIds = input.operationKind === "PAYMENT" ? input.allocations.map((a) => a.intakeId) : input.allocations.map((a) => a.originalAllocationId);
      if (new Set(duplicateIds).size !== duplicateIds.length
        || (input.operationKind !== "PAYMENT" && new Set(input.tenders.map((t) => t.originalTenderId)).size !== input.tenders.length)) {
        fail("PAYMENT_DUPLICATE_TARGET", "같은 대상은 한 줄로 합쳐 입력해 주세요.", 400);
      }
      const occurred = new Date(input.occurredAt).getTime();
      const serverTime = (await tx.query<{ now: Date | string }>("SELECT clock_timestamp() AS now")).rows[0].now;
      if (!Number.isFinite(occurred) || occurred > new Date(serverTime).getTime() + 300_000) fail("PAYMENT_OCCURRED_AT_INVALID", "실제 처리 시각을 확인해 주세요.", 400);
      // Keep the displayed master identity stable through posting as well as
      // checking its fingerprint; no staff account or authentication change.
      const customerLock = await tx.query<{ id: string }>(
        "SELECT id FROM customers WHERE store_id=$1::uuid AND id=$2::uuid FOR UPDATE",[storeId,input.customerId]);
      if (!customerLock.rows[0]) fail("PAYMENT_TARGET_NOT_FOUND", "결제 대상 고객을 찾을 수 없습니다.",404);
      const intakeIds = [...new Set(input.allocations.map((a) => a.intakeId))].sort();
      const locks = await tx.query<{ id: string }>(
        "SELECT id FROM laundry_intakes WHERE store_id=$1::uuid AND customer_id=$2::uuid AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE",
        [storeId, input.customerId, intakeIds]);
      if (locks.rows.length !== intakeIds.length) fail("PAYMENT_TARGET_NOT_FOUND", "같은 고객의 접수만 함께 기록할 수 있습니다.", 404);
      let context = await this.context(tx, storeId, intakeIds[0]);
      if (context.customer.customerId !== input.customerId) fail("PAYMENT_TARGET_NOT_FOUND", "결제 대상 고객이 다릅니다.", 404);
      if (context.customer.identityFingerprint !== input.expectedCustomerFingerprint) fail("PAYMENT_CUSTOMER_STALE", "고객 이름이나 전화번호가 바뀌었습니다. 최신 고객을 확인해 주세요.");
      let byId = new Map(context.intakes.map((i) => [i.summary.intakeId, i]));
      for (const allocation of input.allocations) {
        const target = byId.get(allocation.intakeId);
        if (!target) fail("PAYMENT_TARGET_NOT_FOUND", "결제 대상 접수를 찾을 수 없습니다.", 404);
        if (target.priceFingerprint !== allocation.expectedPriceFingerprint) fail("PAYMENT_PRICE_STALE", "가격이나 품목이 바뀌었습니다. 최신 내용을 확인해 주세요.");
        if (target.ledgerRevision !== allocation.expectedLedgerRevision) fail("PAYMENT_LEDGER_STALE", "다른 화면에서 수납·취소·환불을 기록했습니다. 최신 원장을 확인해 주세요.");
      }
      // 결제 팝업 직원 할인: checked against the prices and garment ledger the staff saw
      // (the fingerprints and revisions just above), recorded under the same locks, then the payment is checked and
      // written against the discounted amounts. Any refusal below rolls the discount back with the payment.
      if (input.operationKind === "PAYMENT" && !isConfirmedPortion(input) && "checkoutDiscount" in input && input.checkoutDiscount) {
        if (!(await garmentLedgerReady(tx))) fail("GARMENT_LEDGER_NOT_READY", "옷별 수납 기록 준비가 필요합니다. 보낸 저장 요청을 보관해 주세요.", 503);
        try {
          await applyCheckoutDiscount(tx, storeId, { operationKey: input.operationKey, requestSha256: hash, customerId: input.customerId,
            allocations: input.allocations, discount: input.checkoutDiscount });
        } catch (error) { throw checkoutDiscountDatabaseError(error); }
        context = await this.context(tx, storeId, intakeIds[0]);
        byId = new Map(context.intakes.map((i) => [i.summary.intakeId, i]));
      }
      let original: PaymentOriginal | undefined;
      let originalChargeBasisMode: string | null = null;
      const originalConfirmedChargeIdentity = new Map<string, {
        confirmedChargeSnapshotWon: string | null;
        confirmedChargeFingerprintSnapshot: string | null;
        basisVersion: number | null; basisSnapshot: PaymentReflectionHoldChargeBasisSnapshot | null;
      }>();
      if (input.operationKind === "PAYMENT") {
        for (const allocation of input.allocations) {
          const target = byId.get(allocation.intakeId)!;
          if (target.summary.paymentCount > 0 && !target.historyCoverageConfirmed) fail("PAYMENT_HISTORY_RECONCILIATION_REQUIRED", "이전 미기록 내역의 별도 대사가 필요합니다. 확인을 억지로 체크하지 마세요.");
          if (isConfirmedPortion(input)) {
            const portion = target.confirmedPortion;
            if (!portion?.canReceivePayment) fail("PAYMENT_NOT_ELIGIBLE", portion?.paymentBlockedReason ?? "확정 금액을 확인해 주세요.");
            if (!("expectedConfirmedChargeFingerprint" in allocation) || allocation.expectedConfirmedChargeFingerprint !== portion.basis.chargeBasisFingerprint) fail("PAYMENT_CONFIRMED_CHARGE_STALE", "확정 금액의 근거가 바뀌었습니다. 최신 내용을 확인해 주세요.");
            if (!(portion.basis.hasUndecidedPrice || portion.basis.hasStartingPrice)
              && BigInt(allocation.amountWon) > BigInt(portion.basis.arithmeticRemainingWon)) fail("PAYMENT_AMOUNT_EXCEEDS_BALANCE", "현재 확정액을 초과한 실제 거래는 전액을 반영 대기로 기록해 주세요.");
          } else {
            if (!target.canReceivePayment) fail("PAYMENT_NOT_ELIGIBLE", target.paymentBlockedReason ?? "수납 대상을 확인해 주세요.");
            if (BigInt(target.summary.netRecordedWon) + BigInt(allocation.amountWon) > BigInt(target.summary.totalWon)) fail("PAYMENT_AMOUNT_EXCEEDS_BALANCE", "접수 금액을 초과해 수납을 기록할 수 없습니다.");
          }
          if (target.firstRecordConfirmationRequired && !allocation.firstRecordConfirmation) fail("PAYMENT_FIRST_RECORD_REQUIRED", "접수별 이전 미기록 내역이 없음을 명시적으로 확인해 주세요.", 400);
          if (target.legacyDifferenceReasonRequired && !allocation.firstRecordConfirmation?.legacyDifferenceReason) fail("PAYMENT_LEGACY_REASON_REQUIRED", "이전 결제 표시와 다른 이유를 4~500자로 기록해 주세요.", 400);
          if (!target.firstRecordConfirmationRequired && allocation.firstRecordConfirmation) fail("PAYMENT_FIRST_RECORD_REQUIRED", "이미 첫 수납이 기록된 접수입니다. 최신 내용을 확인해 주세요.");
        }
      } else {
        original = context.originals.find((o) => o.paymentId === input.originalPaymentId);
        if (!original) fail("PAYMENT_ORIGINAL_NOT_FOUND", "원결제를 찾을 수 없습니다.", 404);
        if (original.revision !== input.expectedOriginalRevision) fail("PAYMENT_ORIGINAL_STALE", "원결제에 취소·환불이 추가되었습니다. 최신 잔액을 확인해 주세요.");
        if (occurred < new Date(original.occurredAt).getTime()) fail("PAYMENT_OCCURRED_AT_INVALID", "취소·환불 시각은 원결제 이전일 수 없습니다.", 400);
        if (amount > BigInt(original.remainingWon)) fail("PAYMENT_REVERSAL_EXCEEDS_REMAINING", "원결제의 남은 금액을 초과할 수 없습니다.");
        for (const tender of input.tenders) {
          const target = original.tenders.find((t) => t.tenderId === tender.originalTenderId);
          if (!target) fail("PAYMENT_ORIGINAL_TARGET_INVALID", "원결제의 결제수단을 선택해 주세요.", 400);
          if (BigInt(tender.amountWon) > BigInt(target.remainingWon)) fail("PAYMENT_REVERSAL_EXCEEDS_REMAINING", "해당 결제수단의 남은 금액을 초과할 수 없습니다.");
        }
        for (const allocation of input.allocations) {
          const target = original.allocations.find((a) => a.allocationId === allocation.originalAllocationId && a.intakeId === allocation.intakeId);
          if (!target) fail("PAYMENT_ORIGINAL_TARGET_INVALID", "원결제의 접수 배분을 선택해 주세요.", 400);
          if (BigInt(allocation.amountWon) > BigInt(target.remainingWon)) fail("PAYMENT_REVERSAL_EXCEEDS_REMAINING", "해당 접수 배분의 남은 금액을 초과할 수 없습니다.");
        }
        const originalAllocationIds = input.allocations.map((allocation) => allocation.originalAllocationId);
        const confirmedChargeRows = await tx.query<OriginalConfirmedChargeIdentityRow>(
          `SELECT id::text,confirmed_charge_snapshot_won::text,
             a.confirmed_charge_fingerprint_snapshot,
             (to_jsonb(a)->>'confirmed_charge_basis_version')::smallint AS confirmed_charge_basis_version,
             to_jsonb(a)->'confirmed_charge_basis_snapshot' AS confirmed_charge_basis_snapshot,
             (SELECT to_jsonb(h)->>'charge_basis_mode' FROM native_payment_headers h WHERE h.store_id=a.store_id AND h.id=a.payment_id) AS charge_basis_mode
           FROM native_payment_allocations a
           WHERE a.store_id=$1::uuid
             AND a.customer_id=$2::uuid
             AND a.payment_id=$3::uuid
             AND a.id=ANY($4::uuid[])
           ORDER BY a.id`,
          [storeId, input.customerId, original.paymentId, originalAllocationIds],
        );
        if (confirmedChargeRows.rows.length !== originalAllocationIds.length) {
          fail("PAYMENT_ORIGINAL_TARGET_INVALID", "원결제의 접수 배분을 선택해 주세요.", 400);
        }
        for (const row of confirmedChargeRows.rows) {
          originalChargeBasisMode = row.charge_basis_mode ?? null;
          originalConfirmedChargeIdentity.set(row.id, {
            confirmedChargeSnapshotWon: row.confirmed_charge_snapshot_won,
            confirmedChargeFingerprintSnapshot: row.confirmed_charge_fingerprint_snapshot,
            basisVersion: row.confirmed_charge_basis_version ?? null,
            basisSnapshot: row.confirmed_charge_basis_snapshot ?? null,
          });
        }
      }
      // 세탁물 시트 2단계: the garment rows of each allocation, planned here under the
      // store, customer and intake locks and inserted right after their allocation. The DB checks them again at commit.
      const garmentRows = new Map<number, GarmentItemAllocationRow[]>();
      const garmentReady = await garmentLedgerReady(tx);
      if (!garmentReady && input.allocations.some((allocation) => allocation.itemIds)) {
        fail("GARMENT_LEDGER_NOT_READY", "옷별 수납 기록 준비가 필요합니다. 보낸 저장 요청을 보관해 주세요.", 503);
      }
      if (garmentReady) try {
        for (const [index, allocation] of input.allocations.entries()) {
          const amountWon = BigInt(allocation.amountWon);
          const itemIds = allocation.itemIds;
          garmentRows.set(index, input.operationKind === "PAYMENT"
            // Without chosen garments the intake-level checks above (balance, confirmed charge) bound the money and the
            // garment ledger never refuses it: an amount the determined garments can take is split over them, anything
            // above (an intake whose garments sum to less than its total, a D④ open-price receipt) is recorded whole at
            // intake level, as before. Chosen garments (itemIds) stay strict. An intake that already holds
            // intake-level money records an unselected payment wholly at intake level and refuses chosen garments
            // (GARMENT_OUTSTANDING_UNKNOWN): its garments' outstanding is unknown.
            ? await planGarmentPaymentRows(tx, storeId, { intakeId: allocation.intakeId, amountWon, itemIds })
            : await planGarmentReversalRows(tx, storeId, { customerId: input.customerId,
              originalAllocationId: (allocation as { originalAllocationId: string }).originalAllocationId, amountWon, itemIds }));
        }
      } catch (error) { throw garmentServiceError(error); }
      const id = randomUUID();
      const chargeBasisMode = isConfirmedPortion(input) ? "CONFIRMED_PORTION" : originalChargeBasisMode;
      await tx.query(`INSERT INTO native_payment_headers(id,store_id,customer_id,operation_kind,amount_won,operation_key,
        request_sha256,original_payment_id,occurred_at,reason,external_action_confirmed,actor_role${chargeBasisMode ? ",charge_basis_mode" : ""})
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11${chargeBasisMode ? ",'CONFIRMED_PORTION'" : ""})`,
        [id,storeId,input.customerId,input.operationKind,input.amountWon,input.operationKey,hash,original?.paymentId ?? null,input.occurredAt,input.reason,"LOCAL_API"]);
      for (const tender of input.tenders) {
        const originalTenderId = "originalTenderId" in tender ? tender.originalTenderId : null;
        const method = "method" in tender ? tender.method : original!.tenders.find((t) => t.tenderId === originalTenderId)!.method;
        await tx.query(`INSERT INTO native_payment_tenders(id,store_id,payment_id,method,amount_won,original_tender_id) VALUES($1,$2,$3,$4,$5,$6)`,
          [randomUUID(),storeId,id,method,tender.amountWon,originalTenderId]);
      }
      for (const [index, allocation] of input.allocations.entries()) {
        const target = byId.get(allocation.intakeId)!;
        const allocationId = randomUUID();
        const originalAllocation = "originalAllocationId" in allocation ? original!.allocations.find((a) => a.allocationId === allocation.originalAllocationId)! : null;
        const confirmedChargeIdentity = originalAllocation
          ? originalConfirmedChargeIdentity.get(originalAllocation.allocationId)
          : null;
        if (originalAllocation && !confirmedChargeIdentity) {
          fail("PAYMENT_ORIGINAL_TARGET_INVALID", "원결제의 접수 배분을 선택해 주세요.", 400);
        }
        const newBasis = isConfirmedPortion(input) ? target.confirmedPortion!.basis : null;
        await tx.query(`INSERT INTO native_payment_allocations(id,store_id,customer_id,payment_id,intake_id,amount_won,
          intake_version_snapshot,charge_total_snapshot_won,original_allocation_id,price_fingerprint_snapshot,first_record_confirmation,legacy_payment_state_snapshot,
          confirmed_charge_snapshot_won,confirmed_charge_fingerprint_snapshot${chargeBasisMode ? ",confirmed_charge_basis_version,confirmed_charge_basis_snapshot" : ""})
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13::bigint,$14::text${chargeBasisMode ? ",$15::smallint,$16::jsonb" : ""})`,
          [allocationId,storeId,input.customerId,id,allocation.intakeId,allocation.amountWon,
            originalAllocation?.intakeVersionSnapshot ?? target.intakeVersion,
            originalAllocation?.chargeTotalSnapshotWon ?? target.summary.totalWon,
            originalAllocation?.allocationId ?? null,
            originalAllocation ? originalAllocation.priceFingerprintSnapshot : target.priceFingerprint,
            "firstRecordConfirmation" in allocation && allocation.firstRecordConfirmation ? JSON.stringify(allocation.firstRecordConfirmation) : null,
            target.summary.legacyPaymentState,
            newBasis?.confirmedChargeWon ?? confirmedChargeIdentity?.confirmedChargeSnapshotWon ?? null,
            newBasis?.chargeBasisFingerprint ?? confirmedChargeIdentity?.confirmedChargeFingerprintSnapshot ?? null,
            ...(chargeBasisMode ? [newBasis ? 1 : confirmedChargeIdentity!.basisVersion,
              JSON.stringify(newBasis ? paymentReflectionHoldChargeBasisSnapshot(newBasis) : confirmedChargeIdentity!.basisSnapshot)] : [])]);
        await insertGarmentItemAllocations(tx, { storeId, customerId: input.customerId, paymentId: id,
          paymentAllocationId: allocationId, intakeId: allocation.intakeId, rows: garmentRows.get(index) ?? [] });
      }
      // item 1: the allocated intakes' settlement marks, last write of this transaction under its store lock.
      await recomputePaymentSettlementMarks(tx, storeId, intakeIds);
      const created =(await tx.query<ReceiptRow>(RECEIPT_SQL, [storeId,input.operationKey])).rows[0];
      return receipt(created, false);
    });
  }
}
