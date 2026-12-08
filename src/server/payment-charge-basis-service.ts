// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  derivePaymentChargeBasis,
  paymentChargeBasisSchema,
  type PaymentChargeBasis,
  type PaymentChargeBasisItemInput,
  type PaymentChargeBasisItemEvidence,
} from "@/domain/payment-charge-basis";
import type { IntakeEffectivePricing } from "@/domain/intake-effective-pricing";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { readIntakeEffectivePricing } from "@/server/intake-effective-pricing";
import {
  PAYMENT_READ_CTES,
  paymentIntakeSummary,
  type PaymentIntakeRow,
} from "@/server/payment-service";

type ReadinessRow = {
  store_exists: boolean;
  process_view_ready: boolean;
  payment_read_ready: boolean;
};

type IntakeAnchorRow = {
  intake_id: string;
  customer_id: string;
  intake_version: string;
  service_fee_won: string;
  full_price_fingerprint: string;
};

type ChargeItemRow = {
  item_id: string;
  item_seq: number;
  legacy_final_price_won: string | null;
  legacy_price_status: string | null;
  legacy_is_starting_price: boolean | null;
  process_line_id: string | null;
  line_seq: number | null;
  role: "BASE" | "ADDITIONAL" | null;
  label: string | null;
  price_revision: string | null;
  list_price_won: string | null;
  final_price_won: string | null;
  price_status: string | null;
  is_starting_price: boolean | null;
};

type LedgerRow = PaymentIntakeRow & { history_coverage_confirmed: boolean };
type PaymentChargeBasisReadOptions = { includeCancelled?: boolean; legacyReconciliationOnly?: boolean };

type EffectiveChargeStateRow = {
  customer_id: string;
  intake_version: string;
  confirmed_charge_won: string;
  net_recorded_won: string;
  arithmetic_remaining_won: string;
  reference_capacity_won: string | null;
  ledger_revision: string;
  payment_count: string;
  history_coverage_confirmed: boolean;
  blocked_reasons: PaymentChargeBasis["blockedReasons"];
  charge_basis_fingerprint: string;
  full_price_fingerprint: string;
};

function withEffectivePricing(
  baseline: PaymentChargeBasis,
  pricing: IntakeEffectivePricing,
  state: EffectiveChargeStateRow,
): PaymentChargeBasis {
  if (state.customer_id !== baseline.customerId
    || state.intake_version !== baseline.intakeVersion
    || state.ledger_revision !== baseline.ledgerRevision
    || state.net_recorded_won !== baseline.netRecordedWon
    || state.confirmed_charge_won !== String(pricing.confirmedChargeWon)
    || pricing.activeItemCount !== baseline.activeItemCount) {
    fail("PAYMENT_CHARGE_BASIS_DATA_INVALID", "유효 가격과 결제 원장의 범위가 일치하지 않습니다.", 503);
  }
  const items = baseline.items.map((item): PaymentChargeBasisItemEvidence => {
    const group = pricing.groups.find((candidate) => candidate.activeItemIds.includes(item.itemId));
    if (!group) return item;
    const included = group.basePricingMode === "GROUP"
      && !pricing.lines.some((line) => line.kind === "STANDALONE_BASE" && line.itemId === item.itemId);
    const lines = pricing.lines.filter((line) => line.itemId === item.itemId
      || included && line.kind === "GROUP_BASE" && line.groupId === group.groupId);
    const confirmed = lines.filter((line) => line.decisionKind !== "UNDECIDED" && !line.isStartingPrice);
    const undecided = lines.filter((line) => line.decisionKind === "UNDECIDED").length;
    const starting = lines.filter((line) => line.isStartingPrice).length;
    const ownConfirmed = confirmed.filter((line) => line.itemId === item.itemId);
    return {
      itemId: item.itemId,
      itemSeq: item.itemSeq,
      source: "PRODUCT_GROUP_COMPONENT",
      productGroupId: group.groupId,
      includedInGroup: included,
      state: confirmed.length > 0 ? undecided > 0 || starting > 0 ? "PARTIAL" : "CONFIRMED"
        : starting > 0 ? "STARTING_PRICE" : "UNDECIDED",
      // The set's amount belongs to its one charge line, never to a component.
      confirmedChargeWon: included ? null
        : String(ownConfirmed.reduce((sum, line) => sum + (line.finalPriceWon ?? 0), 0)),
      processLineIds: lines.flatMap((line) => line.processLineId === null ? [] : [line.processLineId]),
      confirmedProcessCount: ownConfirmed.filter((line) => line.kind === "PROCESS").length,
      confirmedZeroProcessCount: ownConfirmed.filter((line) => line.kind === "PROCESS" && line.decisionKind === "CONFIRMED_ZERO").length,
      undecidedProcessCount: lines.filter((line) => line.kind === "PROCESS" && line.decisionKind === "UNDECIDED").length,
      startingPriceProcessCount: lines.filter((line) => line.kind === "PROCESS" && line.isStartingPrice).length,
      reviewRequired: false,
    };
  });
  const legacyItems = items.filter((item) => item.source === "LEGACY_SNAPSHOT");
  return {
    ...baseline,
    serviceFeeWon: String(pricing.serviceFeeWon),
    confirmedChargeWon: state.confirmed_charge_won,
    arithmeticRemainingWon: state.arithmetic_remaining_won,
    referenceCapacityWon: state.reference_capacity_won,
    historyCoverageConfirmed: state.history_coverage_confirmed,
    chargeBasisFingerprint: state.charge_basis_fingerprint,
    fullPriceFingerprint: state.full_price_fingerprint,
    blockedReasons: state.blocked_reasons,
    canUseConfirmedPortion: state.reference_capacity_won !== null && BigInt(state.reference_capacity_won) > 0n,
    hasUndecidedPrice: pricing.undecidedChargeCount > 0,
    hasStartingPrice: pricing.hasStartingPrice,
    processItemCount: items.filter((item) => item.processLineIds.length > 0).length,
    legacyItemCount: legacyItems.length,
    confirmedProcessCount: items.reduce((sum, item) => sum + item.confirmedProcessCount, 0),
    confirmedZeroProcessCount: items.reduce((sum, item) => sum + item.confirmedZeroProcessCount, 0),
    undecidedProcessCount: items.reduce((sum, item) => sum + item.undecidedProcessCount, 0),
    startingPriceProcessCount: items.reduce((sum, item) => sum + item.startingPriceProcessCount, 0),
    legacyConfirmedItemCount: legacyItems.filter((item) => item.state === "CONFIRMED").length,
    legacyConfirmedZeroItemCount: legacyItems.filter((item) => item.state === "CONFIRMED" && item.confirmedChargeWon === "0").length,
    legacyUnpricedItemCount: legacyItems.filter((item) => item.state === "UNDECIDED").length,
    legacyStartingItemCount: legacyItems.filter((item) => item.state === "STARTING_PRICE").length,
    legacyUncorrectableItemCount: legacyItems.filter((item) => item.state !== "CONFIRMED").length,
    ambiguousEvidenceCount: items.filter((item) => item.reviewRequired).length,
    items,
    effectivePricing: pricing,
  };
}

function fail(code: string, message: string, status: number): never {
  throw new IntakeServiceError(code, message, status);
}

function groupItems(rows: readonly ChargeItemRow[]): PaymentChargeBasisItemInput[] {
  const items = new Map<string, PaymentChargeBasisItemInput>();
  for (const row of rows) {
    let item = items.get(row.item_id);
    if (!item) {
      item = {
        itemId: row.item_id,
        itemSeq: Number(row.item_seq),
        legacyFinalPriceWon: row.legacy_final_price_won === null
          ? null
          : BigInt(row.legacy_final_price_won),
        legacyPriceStatus: row.legacy_price_status,
        legacyIsStartingPrice: row.legacy_is_starting_price,
        processLines: [],
      };
      items.set(row.item_id, item);
    }
    if (row.process_line_id === null) continue;
    if (row.line_seq === null || row.role === null || row.label === null
      || row.price_revision === null || row.is_starting_price === null) {
      fail(
        "PAYMENT_CHARGE_BASIS_DATA_INVALID",
        "확정 금액의 공정 근거를 확인해야 합니다.",
        503,
      );
    }
    (item.processLines as Array<PaymentChargeBasisItemInput["processLines"][number]>).push({
      processLineId: row.process_line_id,
      lineSeq: Number(row.line_seq),
      role: row.role,
      label: row.label,
      priceRevision: BigInt(row.price_revision),
      listPriceWon: row.list_price_won === null ? null : BigInt(row.list_price_won),
      finalPriceWon: row.final_price_won === null ? null : BigInt(row.final_price_won),
      priceStatus: row.price_status,
      isStartingPrice: row.is_starting_price,
    });
  }
  return [...items.values()];
}

/**
 * Computes a store-scoped, read-only charge reference. The caller must supply
 * a trusted server-derived store ID; HTTP body/query store overrides are not a
 * supported input to this module.
 */
export class PaymentChargeBasisService {
  constructor(private readonly database: LaundryDatabase) {}

  private async assertReady(transaction: QueryExecutor, storeId: string): Promise<void> {
    const result = await transaction.query<ReadinessRow>(
      `SELECT
         EXISTS(SELECT 1 FROM stores WHERE id = $1::uuid) AS store_exists,
         to_regclass('public.native_effective_item_process_lines') IS NOT NULL
           AND to_regprocedure('native_payment_price_fingerprint(uuid,uuid)') IS NOT NULL
           AS process_view_ready,
         to_regclass('public.native_payment_headers') IS NOT NULL
           AND to_regclass('public.native_payment_allocations') IS NOT NULL
           AND to_regprocedure('native_intake_addition_price_is_current(uuid,uuid,text,bigint)') IS NOT NULL
           AND to_regprocedure('native_no_charge_current_confirmation(uuid,uuid)') IS NOT NULL
           AS payment_read_ready`,
      [storeId],
    );
    if (!result.rows[0]?.store_exists) {
      fail("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
    }
    if (!result.rows[0].process_view_ready || !result.rows[0].payment_read_ready) {
      fail(
        "PAYMENT_CHARGE_BASIS_NOT_READY",
        "확정 금액 읽기 준비가 필요합니다.",
        503,
      );
    }
  }

  /**
   * Reads the same charge basis inside a caller-owned transaction. Financial
   * writers use this only after applying their documented store/customer/intake
   * lock order; this method never acquires locks or changes transaction mode.
   */
  async readForIntake(
    transaction: QueryExecutor,
    storeId: string,
    intakeId: string,
    options: PaymentChargeBasisReadOptions = {},
  ): Promise<PaymentChargeBasis> {
    await this.assertReady(transaction, storeId);

    const intakeStatePredicate = options.includeCancelled
      ? "intake.intake_state IN ('CONFIRMED','CANCELLED')"
      : "intake.intake_state = 'CONFIRMED' AND intake.cancelled_at IS NULL";
    const anchorResult = await transaction.query<IntakeAnchorRow>(
      `SELECT intake.id AS intake_id,
           intake.customer_id,
           intake.version::text AS intake_version,
           intake.service_fee_won::text AS service_fee_won,
           native_payment_price_fingerprint(intake.store_id, intake.id) AS full_price_fingerprint
         FROM laundry_intakes intake
         JOIN customers customer
           ON customer.store_id = intake.store_id
          AND customer.id = intake.customer_id
         WHERE intake.store_id = $1::uuid
           AND intake.id = $2::uuid
           AND ${intakeStatePredicate}`,
      [storeId, intakeId],
    );
    const anchor = anchorResult.rows[0];
    if (!anchor) {
      fail("PAYMENT_CHARGE_BASIS_NOT_FOUND", "확정 금액 대상 접수를 찾을 수 없습니다.", 404);
    }

    const itemResult = await transaction.query<ChargeItemRow>(
      `SELECT item.id AS item_id,
           item.item_seq,
           item.final_price_won_snapshot::text AS legacy_final_price_won,
           item.price_status_snapshot AS legacy_price_status,
           item.price_is_starting_snapshot AS legacy_is_starting_price,
           process.id AS process_line_id,
           process.line_seq,
           process.role,
           process.label,
           process.price_revision::text AS price_revision,
           process.list_price_won::text AS list_price_won,
           process.final_price_won::text AS final_price_won,
           process.price_status,
           process.is_starting_price
         FROM laundry_items item
         JOIN laundry_intakes intake
           ON intake.store_id = item.store_id
          AND intake.id = item.intake_id
          AND intake.customer_id = $3::uuid
         LEFT JOIN native_effective_item_process_lines process
           ON process.store_id = item.store_id
          AND process.intake_id = item.intake_id
          AND process.item_id = item.id
         WHERE item.store_id = $1::uuid
           AND item.intake_id = $2::uuid
           AND item.cancelled_at IS NULL
         ORDER BY item.item_seq, item.id, process.line_seq, process.id`,
      [storeId, intakeId, anchor.customer_id],
    );

    const ledgerResult = await transaction.query<LedgerRow>(
      `${PAYMENT_READ_CTES}
         SELECT facts.*,
           EXISTS(
             SELECT 1
             FROM valid_allocations allocation
             WHERE allocation.intake_id = facts.intake_id
               AND allocation.customer_id = facts.customer_id
               AND allocation.operation_kind = 'PAYMENT'
               AND allocation.first_record_confirmation->'confirmedNoUnrecordedHistory' = 'true'::jsonb
           ) AS history_coverage_confirmed
         FROM intake_facts facts
         WHERE facts.intake_id = $2::uuid`,
      [storeId, intakeId, "", "", null],
    );
    const ledger = ledgerResult.rows[0];
    if (!ledger || ledger.customer_id !== anchor.customer_id) {
      fail(
        "PAYMENT_CHARGE_BASIS_DATA_INVALID",
        "확정 금액과 결제 원장의 범위를 확인해야 합니다.",
        503,
      );
    }
    const payment = paymentIntakeSummary(ledger);

    let derived = derivePaymentChargeBasis({
      storeId,
      intakeId: anchor.intake_id,
      customerId: anchor.customer_id,
      intakeVersion: BigInt(anchor.intake_version),
      serviceFeeWon: BigInt(anchor.service_fee_won),
      fullPriceFingerprint: anchor.full_price_fingerprint,
      items: groupItems(itemResult.rows),
      netRecordedWon: BigInt(payment.netRecordedWon),
      historyCoverageConfirmed: ledger.history_coverage_confirmed,
      ledgerRevision: BigInt(ledger.ledger_revision),
      paymentCount: ledger.payment_count,
      reversalCount: ledger.reversal_count,
    });
    const effectivePricing = options.legacyReconciliationOnly ? null
      : await readIntakeEffectivePricing(transaction, storeId, intakeId);
    if (effectivePricing) {
      const state = (await transaction.query<EffectiveChargeStateRow>(
        `SELECT customer_id,intake_version::text,confirmed_charge_won::text,net_recorded_won::text,
           arithmetic_remaining_won::text,reference_capacity_won::text,ledger_revision::text,
           payment_count::text,history_coverage_confirmed,blocked_reasons,
           charge_basis_fingerprint,full_price_fingerprint
         FROM native_payment_confirmed_charge_state($1::uuid,$2::uuid,NULL::uuid)`,
        [storeId, intakeId],
      )).rows[0];
      if (!state) fail("PAYMENT_CHARGE_BASIS_DATA_INVALID", "세트 접수의 확정 청구 근거가 없습니다.", 503);
      derived = withEffectivePricing(derived, effectivePricing, state);
    }
    const parsed = paymentChargeBasisSchema.safeParse(derived);
    if (!parsed.success) {
      fail(
        "PAYMENT_CHARGE_BASIS_DATA_INVALID",
        "확정 금액 자료를 확인해야 합니다.",
        503,
      );
    }
    return parsed.data;
  }

  async getForIntake(storeId: string, intakeId: string): Promise<PaymentChargeBasis> {
    return this.database.transaction(async (transaction) => {
      await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      return this.readForIntake(transaction, storeId, intakeId);
    });
  }
}
