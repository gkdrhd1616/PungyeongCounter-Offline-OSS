// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * 세탁물 시트 2단계 바탕 장부, design section C: the server side of the per-garment
 * payment split. It reads one intake's garments, their effective price lines, its set charges and the garment rows already
 * in native_payment_item_allocations, and feeds the pure money domain (src/domain/garment-sheet/money.ts).
 *
 * Every read is scoped by the store_id the caller got from its server runtime. The caller holds the posting locks
 * (store → customer → intakes in id order) when it writes from the result; a read-only caller (posting context) reads
 * the same rows in its own snapshot.
 *
 * An intake whose effective price cannot be read (legacy rows: an item without a starting-price flag, an inconsistent
 * process line, …; native_intake_effective_price refuses them with P0460) has no garment basis: it stays intake-level
 * (UNAVAILABLE), as does an intake with no garment row at all. The read is wrapped in a savepoint so the refusal never
 * aborts the caller's transaction.
 */
import { randomUUID } from "node:crypto";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import {
  allocatePaymentToGarments, GARMENT_OUTSTANDING_UNKNOWN_MESSAGE, GARMENT_SELECTED_RULE, GARMENT_SPLIT_ALGORITHM, GarmentSheetError,
  garmentLedgerStates, garmentOutstandingKnowable, splitIntakeFees, splitReversalToGarments, toWon,
  type GarmentLedgerState, type GarmentPriceLine, type GarmentProductGroupFee, type GarmentSheetErrorCode, type GarmentSheetGarment,
  type GarmentOriginalRow, type GarmentUndeterminedReason, type IntakeFeeSplit,
} from "@/domain/garment-sheet/money";

export type GarmentLedgerBasis =
  | Readonly<{
    status: "READY";
    intakeId: string;
    split: IntakeFeeSplit;
    states: readonly GarmentLedgerState[];
    reasons: ReadonlyMap<string, readonly GarmentUndeterminedReason[]>;
    /** Net of this intake's allocations that have no garment rows (intake-level, legacy or D④ open-price receipts). */
    intakeLevelNetWon: bigint;
  }>
  | Readonly<{ status: "UNAVAILABLE"; intakeId: string; intakeLevelNetWon: bigint }>;

type EffectiveLine = {
  kind: "GROUP_BASE" | "STANDALONE_BASE" | "PROCESS" | "LEGACY_ITEM";
  groupId: string | null; itemId: string | null;
  finalPriceWon: number | string | null; isStartingPrice: boolean | null;
};
type EffectiveGroup = { groupId: string; basePricingMode: "GROUP" | "STANDALONE" | "CANCELLED" };
type EffectivePrice = { serviceFeeWon: number | string; lines: EffectiveLine[]; groups: EffectiveGroup[] };

const won = (value: number | string | bigint) => toWon(typeof value === "number" ? value : String(value));

async function readEffectivePrice(tx: QueryExecutor, storeId: string, intakeId: string): Promise<EffectivePrice | null> {
  const savepoint = `garment_sheet_basis_${randomUUID().replaceAll("-", "")}`;
  await tx.query(`SAVEPOINT ${savepoint}`);
  try {
    const result = await tx.query<{ price: EffectivePrice }>(
      "SELECT native_intake_effective_price($1::uuid,$2::uuid) AS price", [storeId, intakeId]);
    await tx.query(`RELEASE SAVEPOINT ${savepoint}`);
    return result.rows[0]?.price ?? null;
  } catch (error) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    await tx.query(`RELEASE SAVEPOINT ${savepoint}`);
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : "";
    // P0460: the effective price refuses this intake's (legacy) price rows. Anything else is not a basis question.
    if (code === "P0460") return null;
    throw error;
  }
}

/** Whether this database has the garment ledger (schema step e2-0016). A schema without it keeps every payment
 * intake-level, exactly as before. */
export async function garmentLedgerReady(tx: QueryExecutor): Promise<boolean> {
  const result = await tx.query<{ ready: boolean }>(
    `SELECT to_regclass('public.native_payment_item_allocations') IS NOT NULL
        AND to_regprocedure('native_intake_effective_price(uuid,uuid,uuid[])') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

async function intakeLevelNet(tx: QueryExecutor, storeId: string, intakeId: string): Promise<bigint> {
  const result = await tx.query<{ net: string }>(
    `SELECT COALESCE(SUM(CASE WHEN h.operation_kind='PAYMENT' THEN a.amount_won ELSE -a.amount_won END),0)::text AS net
       FROM native_payment_allocations a
       JOIN native_payment_headers h ON h.store_id=a.store_id AND h.customer_id=a.customer_id AND h.id=a.payment_id
      WHERE a.store_id=$1::uuid AND a.intake_id=$2::uuid
        AND NOT EXISTS(SELECT 1 FROM native_payment_item_allocations x
          WHERE x.store_id=a.store_id AND x.payment_allocation_id=a.id)`, [storeId, intakeId]);
  return BigInt(result.rows[0]?.net ?? "0");
}

/** The garment basis of one intake (see the module comment). */
export async function readGarmentLedgerBasis(tx: QueryExecutor, storeId: string, intakeId: string): Promise<GarmentLedgerBasis> {
  if (!(await garmentLedgerReady(tx))) throw new Error("garment ledger is not ready on this schema");
  const intakeLevelNetWon = await intakeLevelNet(tx, storeId, intakeId);
  const price = await readEffectivePrice(tx, storeId, intakeId);
  if (!price) return Object.freeze({ status: "UNAVAILABLE", intakeId, intakeLevelNetWon });
  const items = (await tx.query<{ id: string; item_seq: number; cancelled: boolean; ezhara: boolean }>(
    `SELECT id::text,item_seq,cancelled_at IS NOT NULL AS cancelled,price_status_snapshot IS NOT DISTINCT FROM 'EZHARA_IMPORTED' AS ezhara
       FROM laundry_items WHERE store_id=$1::uuid AND intake_id=$2::uuid ORDER BY item_seq,id`, [storeId, intakeId])).rows;
  // An intake without any garment row (an older header-only shape) has nothing to split: it stays intake-level.
  if (items.length === 0) return Object.freeze({ status: "UNAVAILABLE", intakeId, intakeLevelNetWon });
  const linesByItem = new Map<string, GarmentPriceLine[]>(items.map((item) => [item.id, []]));
  const groupNet = new Map<string, bigint | null>();
  for (const line of price.lines) {
    if (line.kind === "GROUP_BASE") {
      if (line.groupId) groupNet.set(line.groupId, line.finalPriceWon === null ? null : won(line.finalPriceWon));
      continue;
    }
    if (!line.itemId) continue;
    linesByItem.get(line.itemId)?.push({
      finalPriceWon: line.finalPriceWon === null ? null : won(line.finalPriceWon),
      isStartingPrice: line.isStartingPrice,
    });
  }
  const groupModes = new Map(price.groups.map((group) => [group.groupId, group.basePricingMode]));
  // INCLUDED components of a group still charged as a set; their weight is the standalone base snapshot.
  const components = (await tx.query<{ group_id: string; item_id: string; decision_kind: string; amount_won: number | null }>(
    `SELECT component.group_id::text,component.item_id::text,b.decision_kind,b.amount_won
       FROM native_intake_product_group_components component
       JOIN native_intake_product_group_base_snapshots b ON b.store_id=component.store_id AND b.intake_id=component.intake_id
        AND b.group_id=component.group_id AND b.component_key=component.component_key AND b.item_id=component.item_id
      WHERE component.store_id=$1::uuid AND component.intake_id=$2::uuid AND component.price_decision_kind='INCLUDED_IN_GROUP'
      ORDER BY component.group_id,component.component_sequence`, [storeId, intakeId])).rows;
  const groups = new Map<string, { groupId: string; netChargeWon: bigint | null; components: { itemId: string; standalonePriceWon: bigint | null }[] }>();
  for (const component of components) {
    if (groupModes.get(component.group_id) !== "GROUP" || !groupNet.has(component.group_id)) continue;
    const group = groups.get(component.group_id) ?? { groupId: component.group_id, netChargeWon: groupNet.get(component.group_id)!, components: [] };
    group.components.push({ itemId: component.item_id, standalonePriceWon: component.decision_kind === "CONFIRMED_AMOUNT" && component.amount_won !== null
      ? won(component.amount_won) : component.decision_kind === "CONFIRMED_ZERO" ? 0n : null });
    groups.set(component.group_id, group);
  }
  const garments: GarmentSheetGarment[] = items.map((item) => ({
    itemId: item.id, itemSeq: item.item_seq, cancelled: item.cancelled, priceLines: linesByItem.get(item.id) ?? [],
  }));
  const split = splitIntakeFees({
    garments, serviceFeeWon: won(price.serviceFeeWon),
    serviceFeeEmbeddedInItemPrices: items.some((item) => item.ezhara),
    productGroups: [...groups.values()] as GarmentProductGroupFee[],
  });
  const paid = (await tx.query<{ item_id: string; net: string }>(
    `SELECT x.item_id::text,SUM(CASE WHEN h.operation_kind='PAYMENT' THEN x.amount_won ELSE -x.amount_won END)::text AS net
       FROM native_payment_item_allocations x
       JOIN native_payment_headers h ON h.store_id=x.store_id AND h.customer_id=x.customer_id AND h.id=x.payment_id
      WHERE x.store_id=$1::uuid AND x.intake_id=$2::uuid GROUP BY x.item_id`, [storeId, intakeId])).rows;
  const states = garmentLedgerStates(split, new Map(paid.map((row) => [row.item_id, BigInt(row.net)])));
  const reasons = new Map(split.garments.flatMap((due) => due.state === "UNDETERMINED" ? [[due.itemId, due.reasons] as const] : []));
  return Object.freeze({ status: "READY", intakeId, split, states: Object.freeze(states), reasons, intakeLevelNetWon });
}

/** The garment rows of one original PAYMENT allocation with what is already reversed of each. */
export async function readOriginalGarmentRows(
  tx: QueryExecutor, storeId: string, customerId: string, originalAllocationId: string,
): Promise<GarmentOriginalRow[]> {
  const rows = (await tx.query<{ id: string; item_id: string; item_seq: number; amount_won: string; reversed_won: string }>(
    `SELECT x.id::text,x.item_id::text,item.item_seq,x.amount_won::text,
        COALESCE((SELECT SUM(r.amount_won) FROM native_payment_item_allocations r
          WHERE r.store_id=x.store_id AND r.original_item_allocation_id=x.id),0)::text AS reversed_won
       FROM native_payment_item_allocations x
       JOIN laundry_items item ON item.store_id=x.store_id AND item.intake_id=x.intake_id AND item.id=x.item_id
      WHERE x.store_id=$1::uuid AND x.customer_id=$2::uuid AND x.payment_allocation_id=$3::uuid
      ORDER BY item.item_seq,x.id`, [storeId, customerId, originalAllocationId])).rows;
  return rows.map((row) => ({ itemAllocationId: row.id, itemId: row.item_id, itemSeq: row.item_seq,
    amountWon: BigInt(row.amount_won), reversedWon: BigInt(row.reversed_won) }));
}

/** One garment row to insert under the posting locks (the DB checks the sums and bounds again at commit). */
export type GarmentItemAllocationRow = Readonly<{
  itemId: string; amountWon: bigint; originalItemAllocationId: string | null; rule: string;
}>;

export async function insertGarmentItemAllocations(tx: QueryExecutor, input: Readonly<{
  storeId: string; customerId: string; paymentId: string; paymentAllocationId: string; intakeId: string;
  rows: readonly (GarmentItemAllocationRow & { id?: string })[];
}>): Promise<void> {
  for (const row of input.rows) {
    await tx.query(`INSERT INTO native_payment_item_allocations(store_id,id,customer_id,payment_id,payment_allocation_id,
        intake_id,item_id,amount_won,original_item_allocation_id,allocation_rule)
      VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::uuid,$7::uuid,$8::bigint,$9::uuid,$10::text)`,
    [input.storeId, row.id ?? randomUUID(), input.customerId, input.paymentId, input.paymentAllocationId, input.intakeId,
      row.itemId, row.amountWon.toString(), row.originalItemAllocationId, row.rule]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The shared helper every PAYMENT / reversal writer uses (design section C): PaymentPostingCore, the central offline
// receipt and the reflection-hold resolution. Shared payment records post through
// PaymentPostingService → PaymentPostingCore, so they reach it there.
// ---------------------------------------------------------------------------------------------------------------------

/** The garment refusals that are a bad request (the garments named are not the caller's to choose); the rest are 409. */
const GARMENT_INPUT_ERRORS: ReadonlySet<GarmentSheetErrorCode> = new Set([
  "GARMENT_AMOUNT_INVALID", "GARMENT_SELECTION_INVALID", "GARMENT_NOT_IN_INTAKE", "GARMENT_NOT_IN_ORIGINAL_PAYMENT",
]);

/** A garment refusal shown as is (stable code, Korean message, the garments it is about); anything else is rethrown. */
export function garmentServiceError(error: unknown): unknown {
  if (error instanceof GarmentSheetError) {
    return new IntakeServiceError(error.code, error.message, GARMENT_INPUT_ERRORS.has(error.code) ? 400 : 409,
      { itemIds: [...error.itemIds] });
  }
  return error;
}

/** Outstanding of the determined garments (due − net paid on their garment rows, never below 0). */
export function determinedOutstandingWon(states: readonly GarmentLedgerState[]): bigint {
  return states.reduce((total, state) => total
    + (state.state === "DETERMINED" && state.dueWon !== null && state.dueWon > state.paidNetWon ? state.dueWon - state.paidNetWon : 0n), 0n);
}

/**
 * The garment rows of one PAYMENT allocation. The caller holds the store → customer → intake locks, has checked
 * garmentLedgerReady and has already run its own intake-level checks (balance, ledger revision, fingerprint, confirmed
 * charge), which alone bound the money. With itemIds the split is ITEM_SELECTED_V1 and strict (a garment refusal throws).
 * Without, the garment ledger never refuses the money: an amount the determined garments can take (1..Σ their outstanding)
 * is split by PROPORTIONAL_LAST_REMAINDER_V1 over them; any other amount (above that sum, or with no determined garment
 * still owing) keeps the whole allocation intake-level ([]), as an intake whose garments sum to less than its total (an
 * EZHARA_IMPORTED fee, an open price, intake-level money) or a D④ open-price receipt needs. An
 * intake without a garment basis stays intake-level ([]); choosing garments there is refused with
 * GARMENT_BASIS_UNAVAILABLE. An intake that already holds intake-level money (INTAKE_LEVEL_MONEY in the money domain: its
 * garments' outstanding is unknown) never splits by garment: a payment without itemIds is recorded wholly at intake level
 * ([]) and choosing garments is refused with GARMENT_OUTSTANDING_UNKNOWN (at f530a677; a reflection-hold
 * resolution, whose held choice is fixed, plans again without itemIds instead). Garment refusals
 * throw GarmentSheetError (see garmentServiceError).
 */
export async function planGarmentPaymentRows(tx: QueryExecutor, storeId: string, input: Readonly<{
  intakeId: string; amountWon: bigint; itemIds?: readonly string[];
}>): Promise<GarmentItemAllocationRow[]> {
  const basis = await readGarmentLedgerBasis(tx, storeId, input.intakeId);
  if (basis.status === "UNAVAILABLE") {
    if (input.itemIds) {
      throw new IntakeServiceError("GARMENT_BASIS_UNAVAILABLE",
        "이 접수는 옷별 금액을 읽을 수 없어 옷을 골라 받을 수 없습니다. 접수 단위로 받으세요.", 409);
    }
    return [];
  }
  if (!garmentOutstandingKnowable(basis.intakeLevelNetWon)) {
    if (input.itemIds) throw new GarmentSheetError("GARMENT_OUTSTANDING_UNKNOWN", GARMENT_OUTSTANDING_UNKNOWN_MESSAGE, input.itemIds);
    return [];
  }
  if (!input.itemIds && input.amountWon > determinedOutstandingWon(basis.states)) return [];
  const split = allocatePaymentToGarments({ amountWon: input.amountWon, garments: basis.states, itemIds: input.itemIds });
  return split.allocations.map((share) => ({ itemId: share.itemId, amountWon: share.amountWon,
    originalItemAllocationId: null, rule: split.rule }));
}

/** The garment rows of one reversal allocation, over the original allocation's garment rows ([] for a legacy original). */
export async function planGarmentReversalRows(tx: QueryExecutor, storeId: string, input: Readonly<{
  customerId: string; originalAllocationId: string; amountWon: bigint; itemIds?: readonly string[];
}>): Promise<GarmentItemAllocationRow[]> {
  const originalRows = await readOriginalGarmentRows(tx, storeId, input.customerId, input.originalAllocationId);
  const split = splitReversalToGarments({ amountWon: input.amountWon, originalRows, itemIds: input.itemIds });
  return split.allocations.map((share) => ({ itemId: share.itemId, amountWon: share.amountWon,
    originalItemAllocationId: share.originalItemAllocationId, rule: split.rule! }));
}

/** A garment row a source device already wrote for one PAYMENT allocation (offline receipt itemAllocations). */
export type SuppliedGarmentPaymentRow = Readonly<{ id: string; itemId: string; amountWon: bigint; rule: string }>;

/**
 * Whether a device's garment rows for one PAYMENT allocation can be replayed at central as they are: the intake has a
 * garment basis here and holds no intake-level money (else GARMENT_OUTSTANDING_UNKNOWN: what each garment owes is not
 * known), every row names a different determined garment of this intake and stays within what that garment still owes
 * here, and the rows add up to the allocation. Returns a review reason, or null when they can be replayed.
 */
export async function reviewSuppliedGarmentPaymentRows(tx: QueryExecutor, storeId: string, input: Readonly<{
  intakeId: string; amountWon: bigint; rows: readonly SuppliedGarmentPaymentRow[];
}>): Promise<string | null> {
  const total = input.rows.reduce((sum, row) => sum + row.amountWon, 0n);
  if (input.rows.length === 0 || total !== input.amountWon || new Set(input.rows.map((row) => row.itemId)).size !== input.rows.length
    || input.rows.some((row) => row.amountWon < 1n || (row.rule !== GARMENT_SELECTED_RULE && row.rule !== GARMENT_SPLIT_ALGORITHM))) {
    return "GARMENT_ALLOCATION_INVALID";
  }
  const basis = await readGarmentLedgerBasis(tx, storeId, input.intakeId);
  if (basis.status === "UNAVAILABLE") return "GARMENT_BASIS_UNAVAILABLE";
  if (!garmentOutstandingKnowable(basis.intakeLevelNetWon)) return "GARMENT_OUTSTANDING_UNKNOWN";
  const states = new Map(basis.states.map((state) => [state.itemId, state]));
  for (const row of input.rows) {
    const state = states.get(row.itemId);
    if (!state) return "GARMENT_NOT_IN_INTAKE";
    if (state.state === "CANCELLED") return "GARMENT_CANCELLED";
    if (state.state !== "DETERMINED" || state.dueWon === null) return "GARMENT_AMOUNT_UNDETERMINED";
    const outstanding = state.dueWon > state.paidNetWon ? state.dueWon - state.paidNetWon : 0n;
    if (row.amountWon > outstanding) return "GARMENT_PAYMENT_EXCEEDS_DUE";
  }
  return null;
}
