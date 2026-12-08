// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * 세탁물 시트 2단계 바탕 장부: the per-garment money
 * arithmetic shared by central and device. One garment = one laundry_items row.
 *
 * Pure and exact: every amount is a bigint of won (never a float), nothing here reads, saves or sends. The server stage
 * feeds it rows it read under its own locks (store_id from the server runtime only) and writes the result rows itself.
 *
 * - garmentOwnAmount: a garment's own charge over its effective active price lines. Explicit 0 is a determined 0; a NULL
 *   line, a starting price ("○○원부터") or an unknown starting flag is UNDETERMINED (미정 never reads as 0원).
 * - splitIntakeFees (decision 3): every intake-level fee (a native separate service fee, each decided set/product-group net
 *   charge) is split over its participating DETERMINED garments by PROPORTIONAL_LAST_REMAINDER_V1. Garment due = own amount
 *   + its fee shares, so the dues of the determined garments add up to the intake's confirmed charge.
 * - allocatePaymentToGarments: one payment allocation split over selected garments (ITEM_SELECTED_V1) or over every
 *   determined garment still owing (PROPORTIONAL_LAST_REMAINDER_V1), never more than a garment's outstanding.
 * - splitReversalToGarments: a cancellation/refund over the garment rows of the original allocation.
 *
 * The algorithm (docs/GARMENT_SHEET_SPEC_V1.md "PROPORTIONAL_LAST_REMAINDER_V1"): participants ordered by item_seq; a
 * participant with weight 0 gets 0 (when every weight is 0, every weight counts as 1); each positive-weight participant but
 * the last gets floor(amount × weight / Σ weights); the last positive-weight participant gets the remainder. With caps
 * (payments, reversals) a share never passes its cap: what the last cannot take moves to the previous participants, from
 * the highest item_seq down. It is deliberately not the coupon's WEIGHT_LARGEST_REMAINDER_V1.
 */

export const GARMENT_SPLIT_ALGORITHM = "PROPORTIONAL_LAST_REMAINDER_V1" as const;
export const GARMENT_SELECTED_RULE = "ITEM_SELECTED_V1" as const;
export type GarmentAllocationRule = typeof GARMENT_SPLIT_ALGORITHM | typeof GARMENT_SELECTED_RULE;

/** The ledger's amount ceiling (native_payment_* amount_won ≤ 2^53 − 1). */
export const GARMENT_MAX_WON = 9_007_199_254_740_991n;

export type GarmentSheetErrorCode =
  | "GARMENT_NOT_IN_INTAKE"
  | "GARMENT_CANCELLED"
  | "GARMENT_AMOUNT_UNDETERMINED"
  | "GARMENT_ALREADY_SETTLED"
  | "GARMENT_PAYMENT_EXCEEDS_DUE"
  | "GARMENT_NO_DETERMINED_AMOUNT"
  | "GARMENT_AMOUNT_INVALID"
  | "GARMENT_SELECTION_INVALID"
  | "GARMENT_NOT_IN_ORIGINAL_PAYMENT"
  | "GARMENT_ALREADY_REVERSED"
  | "GARMENT_REVERSAL_EXCEEDS_PAID"
  | "GARMENT_REVERSAL_NOT_SPLIT"
  | "GARMENT_OUTSTANDING_UNKNOWN";

/** A refusal staff see (Korean message) with a stable code; itemIds names the garments it is about. */
export class GarmentSheetError extends Error {
  readonly code: GarmentSheetErrorCode;
  readonly itemIds: readonly string[];
  constructor(code: GarmentSheetErrorCode, message: string, itemIds: readonly string[] = []) {
    super(message);
    this.name = "GarmentSheetError";
    this.code = code;
    this.itemIds = Object.freeze([...itemIds]);
  }
}

/** Inputs that break this module's contract (a caller bug, not a staff choice): never shown as a business refusal. */
export class GarmentSheetInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GarmentSheetInputError";
  }
}

/** Exact won from a DB/JSON value: a safe non-negative integer number, a digit string or a bigint. */
export function toWon(value: bigint | number | string): bigint {
  if (typeof value === "bigint") return requireWon(value, "won");
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new GarmentSheetInputError(`won must be a safe non-negative integer: ${value}`);
    return BigInt(value);
  }
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new GarmentSheetInputError(`won must be digits: ${JSON.stringify(value)}`);
  return requireWon(BigInt(value), "won");
}

function requireWon(value: bigint, label: string): bigint {
  if (typeof value !== "bigint" || value < 0n || value > GARMENT_MAX_WON) throw new GarmentSheetInputError(`${label} must be 0..${GARMENT_MAX_WON} won`);
  return value;
}

const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);

/**
 * PROPORTIONAL_LAST_REMAINDER_V1 over weights already in item_seq order. caps (same length) bound each share; the
 * caller guarantees amount ≤ Σ caps. Returns one share per weight.
 */
export function splitProportionalLastRemainder(amountWon: bigint, weights: readonly bigint[], caps?: readonly bigint[]): bigint[] {
  requireWon(amountWon, "amount");
  if (weights.length === 0) {
    if (amountWon === 0n) return [];
    throw new GarmentSheetInputError("an amount cannot be split over no participants");
  }
  for (const weight of weights) requireWon(weight, "weight");
  if (caps) {
    if (caps.length !== weights.length) throw new GarmentSheetInputError("one cap per weight");
    for (const cap of caps) requireWon(cap, "cap");
    if (amountWon > sum(caps)) throw new GarmentSheetInputError("amount exceeds the caps");
  }
  const total = sum(weights);
  const effective = total === 0n ? weights.map(() => 1n) : weights;
  const effectiveTotal = total === 0n ? BigInt(weights.length) : total;
  const shares = weights.map(() => 0n);
  let last = -1;
  effective.forEach((weight, index) => { if (weight > 0n) last = index; });
  let given = 0n;
  effective.forEach((weight, index) => {
    if (weight === 0n || index === last) return;
    shares[index] = (amountWon * weight) / effectiveTotal;
    given += shares[index];
  });
  shares[last] = amountWon - given;
  if (caps) {
    // floor(amount × w / W) ≤ cap whenever w ≤ cap and amount ≤ W, so only the remainder can pass a cap.
    let excess = 0n;
    shares.forEach((share, index) => {
      if (share > caps[index]) { excess += share - caps[index]; shares[index] = caps[index]; }
    });
    for (let index = shares.length - 1; index >= 0 && excess > 0n; index -= 1) {
      const room = caps[index] - shares[index];
      const moved = room < excess ? room : excess;
      shares[index] += moved;
      excess -= moved;
    }
    if (excess > 0n) throw new GarmentSheetInputError("amount exceeds the caps");
  }
  return shares;
}

/** One effective active price line charged on the garment itself (native_effective_item_process_lines, or the item's
 * own snapshot when it has no process lines). A set component's BASE line in GROUP mode is not passed: the set charge
 * is a fee of the group. */
export type GarmentPriceLine = Readonly<{ finalPriceWon: bigint | null; isStartingPrice: boolean | null }>;

export type GarmentUndeterminedReason =
  | "PRICE_UNDECIDED"
  | "STARTING_PRICE"
  | "PRICE_BASIS_UNKNOWN"
  | "NO_PRICE_LINE"
  | "GROUP_CHARGE_UNDECIDED";

export type GarmentOwnAmount =
  | Readonly<{ state: "DETERMINED"; ownWon: bigint }>
  | Readonly<{ state: "UNDETERMINED"; reasons: readonly GarmentUndeterminedReason[] }>
  | Readonly<{ state: "CANCELLED" }>;

export type GarmentSheetGarment = Readonly<{
  itemId: string;
  /** laundry_items.item_seq: the order of the sheet and of every split. */
  itemSeq: number;
  cancelled: boolean;
  priceLines: readonly GarmentPriceLine[];
}>;

/**
 * A garment's own amount. A component included in a set may have no own line (its base is the set charge), so its own
 * amount is then a determined 0; any other garment without a price line is UNDETERMINED (never 0원).
 */
export function garmentOwnAmount(garment: GarmentSheetGarment, options: { includedInProductGroup?: boolean } = {}): GarmentOwnAmount {
  if (garment.cancelled) return { state: "CANCELLED" };
  const reasons = new Set<GarmentUndeterminedReason>();
  let own = 0n;
  for (const line of garment.priceLines) {
    if (line.finalPriceWon === null) reasons.add("PRICE_UNDECIDED");
    else own += requireWon(line.finalPriceWon, "finalPriceWon");
    if (line.isStartingPrice === null) reasons.add("PRICE_BASIS_UNKNOWN");
    else if (line.isStartingPrice) reasons.add("STARTING_PRICE");
  }
  if (garment.priceLines.length === 0 && !options.includedInProductGroup) reasons.add("NO_PRICE_LINE");
  if (reasons.size) return { state: "UNDETERMINED", reasons: Object.freeze([...reasons]) };
  return { state: "DETERMINED", ownWon: requireWon(own, "own amount") };
}

/** One set/product group in GROUP mode: its decided net charge (GROUP_BASE line list − discount) or null (UNDECIDED), and
 * its INCLUDED components with their standalone base price (the split weight; null weighs 0). */
export type GarmentProductGroupFee = Readonly<{
  groupId: string;
  netChargeWon: bigint | null;
  components: readonly Readonly<{ itemId: string; standalonePriceWon: bigint | null }>[];
}>;

export type IntakeFeeSplitInput = Readonly<{
  garments: readonly GarmentSheetGarment[];
  /** laundry_intakes.service_fee_won. */
  serviceFeeWon: bigint;
  /** True for an intake whose item prices already carry its extras (EZHARA_IMPORTED): the fee is never split again. */
  serviceFeeEmbeddedInItemPrices: boolean;
  productGroups: readonly GarmentProductGroupFee[];
}>;

export type GarmentFeeShare = Readonly<{ feeKey: string; amountWon: bigint }>;

export type GarmentDue =
  | Readonly<{ itemId: string; itemSeq: number; state: "DETERMINED"; ownWon: bigint; feeShares: readonly GarmentFeeShare[]; dueWon: bigint }>
  | Readonly<{ itemId: string; itemSeq: number; state: "UNDETERMINED"; reasons: readonly GarmentUndeterminedReason[] }>
  | Readonly<{ itemId: string; itemSeq: number; state: "CANCELLED" }>;

export type IntakeFeeSplit = Readonly<{
  algorithm: typeof GARMENT_SPLIT_ALGORITHM;
  /** In item_seq order, cancelled garments included with state CANCELLED (they owe nothing). */
  garments: readonly GarmentDue[];
  /** Σ dues of the determined garments. */
  determinedDueWon: bigint;
  /** A fee with no determined participant yet (it waits for a price decision; never paid at intake level here). */
  unallocatedFeeWon: bigint;
  allDetermined: boolean;
}>;

export const SERVICE_FEE_KEY = "SERVICE_FEE";
export const productGroupFeeKey = (groupId: string) => `PRODUCT_GROUP:${groupId}`;

function orderedGarments(garments: readonly GarmentSheetGarment[]): GarmentSheetGarment[] {
  const ids = new Set<string>(), seqs = new Set<number>();
  for (const garment of garments) {
    if (typeof garment.itemId !== "string" || !garment.itemId) throw new GarmentSheetInputError("itemId is required");
    if (!Number.isSafeInteger(garment.itemSeq) || garment.itemSeq <= 0) throw new GarmentSheetInputError(`itemSeq must be a positive integer: ${garment.itemSeq}`);
    if (ids.has(garment.itemId)) throw new GarmentSheetInputError(`duplicate itemId ${garment.itemId}`);
    if (seqs.has(garment.itemSeq)) throw new GarmentSheetInputError(`duplicate itemSeq ${garment.itemSeq}`);
    ids.add(garment.itemId); seqs.add(garment.itemSeq);
  }
  return [...garments].sort((left, right) => left.itemSeq - right.itemSeq);
}

/** Decision 3: own amount + shares of the intake-level fees per garment, exact to the won. */
export function splitIntakeFees(input: IntakeFeeSplitInput): IntakeFeeSplit {
  const garments = orderedGarments(input.garments);
  const byId = new Map(garments.map((garment) => [garment.itemId, garment]));
  const groupOf = new Map<string, GarmentProductGroupFee>();
  const groupIds = new Set<string>();
  for (const group of input.productGroups) {
    if (groupIds.has(group.groupId)) throw new GarmentSheetInputError(`duplicate product group ${group.groupId}`);
    groupIds.add(group.groupId);
    if (group.netChargeWon !== null) requireWon(group.netChargeWon, "netChargeWon");
    if (group.components.length === 0) throw new GarmentSheetInputError(`product group ${group.groupId} has no component`);
    for (const component of group.components) {
      const garment = byId.get(component.itemId);
      if (!garment) throw new GarmentSheetInputError(`product group component ${component.itemId} is not a garment of this intake`);
      // A cancelled component switches the whole group to standalone charges: the caller passes no group for it then.
      if (garment.cancelled) throw new GarmentSheetInputError(`product group ${group.groupId} in GROUP mode has a cancelled component`);
      if (groupOf.has(component.itemId)) throw new GarmentSheetInputError(`garment ${component.itemId} is in two product groups`);
      if (component.standalonePriceWon !== null) requireWon(component.standalonePriceWon, "standalonePriceWon");
      groupOf.set(component.itemId, group);
    }
  }
  const serviceFee = requireWon(input.serviceFeeWon, "serviceFeeWon");

  const own = new Map<string, GarmentOwnAmount>();
  for (const garment of garments) {
    let amount = garmentOwnAmount(garment, { includedInProductGroup: groupOf.has(garment.itemId) });
    const group = groupOf.get(garment.itemId);
    if (group && group.netChargeWon === null && amount.state !== "CANCELLED") {
      const reasons = amount.state === "UNDETERMINED" ? amount.reasons : [];
      amount = { state: "UNDETERMINED", reasons: Object.freeze([...reasons, "GROUP_CHARGE_UNDECIDED" as const]) };
    }
    own.set(garment.itemId, amount);
  }
  const determined = garments.filter((garment) => own.get(garment.itemId)!.state === "DETERMINED");
  const ownWon = (garment: GarmentSheetGarment) => (own.get(garment.itemId) as { ownWon: bigint }).ownWon;
  const shares = new Map<string, GarmentFeeShare[]>(determined.map((garment) => [garment.itemId, []]));
  let unallocated = 0n;
  const addFee = (feeKey: string, amountWon: bigint, participants: readonly GarmentSheetGarment[], weights: readonly bigint[]) => {
    if (amountWon === 0n) return;
    if (participants.length === 0) { unallocated += amountWon; return; }
    splitProportionalLastRemainder(amountWon, weights).forEach((share, index) => {
      if (share > 0n) shares.get(participants[index].itemId)!.push({ feeKey, amountWon: share });
    });
  };

  // The SQL effective price charges the service fee only while some garment is active.
  const anyActive = garments.some((garment) => !garment.cancelled);
  if (!input.serviceFeeEmbeddedInItemPrices && anyActive) addFee(SERVICE_FEE_KEY, serviceFee, determined, determined.map(ownWon));
  for (const group of input.productGroups) {
    if (group.netChargeWon === null) continue;
    const weightOf = new Map(group.components.map((component) => [component.itemId, component.standalonePriceWon ?? 0n]));
    const participants = determined.filter((garment) => weightOf.has(garment.itemId));
    addFee(productGroupFeeKey(group.groupId), group.netChargeWon, participants, participants.map((garment) => weightOf.get(garment.itemId)!));
  }

  const dues: GarmentDue[] = garments.map((garment) => {
    const amount = own.get(garment.itemId)!;
    const base = { itemId: garment.itemId, itemSeq: garment.itemSeq };
    if (amount.state === "CANCELLED") return Object.freeze({ ...base, state: "CANCELLED" as const });
    if (amount.state === "UNDETERMINED") return Object.freeze({ ...base, state: "UNDETERMINED" as const, reasons: amount.reasons });
    const feeShares = Object.freeze(shares.get(garment.itemId)!.map((share) => Object.freeze(share)));
    return Object.freeze({ ...base, state: "DETERMINED" as const, ownWon: amount.ownWon, feeShares,
      dueWon: amount.ownWon + sum(feeShares.map((share) => share.amountWon)) });
  });
  return Object.freeze({
    algorithm: GARMENT_SPLIT_ALGORITHM,
    garments: Object.freeze(dues),
    determinedDueWon: sum(dues.map((due) => (due.state === "DETERMINED" ? due.dueWon : 0n))),
    unallocatedFeeWon: unallocated,
    allDetermined: dues.every((due) => due.state !== "UNDETERMINED"),
  });
}

/** A garment's place in the payment ledger: its due (null unless DETERMINED) and the net it has received so far
 * (Σ its PAYMENT item rows − Σ its reversal item rows). */
export type GarmentLedgerState = Readonly<{
  itemId: string;
  itemSeq: number;
  state: GarmentDue["state"];
  dueWon: bigint | null;
  paidNetWon: bigint;
}>;

/** Joins a fee split with the garments' received nets (missing ⇒ 0). */
export function garmentLedgerStates(split: IntakeFeeSplit, paidNetWonByItemId: ReadonlyMap<string, bigint>): GarmentLedgerState[] {
  return split.garments.map((due) => ({
    itemId: due.itemId,
    itemSeq: due.itemSeq,
    state: due.state,
    dueWon: due.state === "DETERMINED" ? due.dueWon : null,
    paidNetWon: requireWon(paidNetWonByItemId.get(due.itemId) ?? 0n, "paidNetWon"),
  }));
}

/**
 * INTAKE_LEVEL_MONEY: money of an intake recorded without garment rows ("접수 단위 결제": a payment
 * above what the determined garments owed, legacy rows, a D④ open-price receipt) belongs to the intake, not to any garment.
 * While an intake holds such money (its intake-level net is not 0) what each garment still owes cannot be known: the
 * intake-level money may already cover it. A garment whose own rows already cover its due still owes 0 (intake-level money
 * can only lower what a garment owes); any other determined garment's outstanding is unknown and is never shown as a
 * number (so it is never read as money to collect). Past payments are never re-split to make it known.
 */
export type GarmentOutstandingStatus = "KNOWN" | "UNDETERMINED_PRICE" | "CANCELLED" | "INTAKE_LEVEL_PAID";
/** The intake-level counterpart: KNOWN (a number) or INTAKE_LEVEL_PAID (null). */
export type GarmentOutstandingTotalStatus = "KNOWN" | "INTAKE_LEVEL_PAID";
/** The words stage 3 shows in place of a garment's 미수 while it is INTAKE_LEVEL_PAID. */
export const GARMENT_OUTSTANDING_INTAKE_LEVEL_TEXT = "접수 단위 수납으로 옷별 미확정" as const;
/** GARMENT_OUTSTANDING_UNKNOWN: garments chosen on an intake that holds intake-level money. */
export const GARMENT_OUTSTANDING_UNKNOWN_MESSAGE =
  "접수 단위로 받은 돈이 있어 옷별 미수를 알 수 없습니다. 옷을 고르지 말고 접수 단위로 받으세요." as const;

/** Whether an intake's garment outstanding amounts are knowable (no intake-level money: its intake-level net is 0). */
export function garmentOutstandingKnowable(intakeLevelNetWon: bigint): boolean {
  return intakeLevelNetWon === 0n;
}

/** One garment's outstanding under INTAKE_LEVEL_MONEY (see above): a number only when it is KNOWN. */
export function garmentOutstanding(state: GarmentLedgerState, intakeLevelNetWon: bigint):
  Readonly<{ outstandingWon: bigint | null; status: GarmentOutstandingStatus }> {
  if (state.state === "CANCELLED") return { outstandingWon: null, status: "CANCELLED" };
  if (state.state !== "DETERMINED" || state.dueWon === null) return { outstandingWon: null, status: "UNDETERMINED_PRICE" };
  const byRows = state.dueWon > state.paidNetWon ? state.dueWon - state.paidNetWon : 0n;
  if (byRows > 0n && !garmentOutstandingKnowable(intakeLevelNetWon)) return { outstandingWon: null, status: "INTAKE_LEVEL_PAID" };
  return { outstandingWon: byRows, status: "KNOWN" };
}

/** Σ outstanding of the determined garments, or null (INTAKE_LEVEL_PAID) when any of them is unknown. */
export function garmentOutstandingTotal(states: readonly GarmentLedgerState[], intakeLevelNetWon: bigint):
  Readonly<{ determinedOutstandingWon: bigint | null; status: GarmentOutstandingTotalStatus }> {
  let total = 0n;
  for (const state of states) {
    const outstanding = garmentOutstanding(state, intakeLevelNetWon);
    if (outstanding.status === "INTAKE_LEVEL_PAID") return { determinedOutstandingWon: null, status: "INTAKE_LEVEL_PAID" };
    total += outstanding.outstandingWon ?? 0n;
  }
  return { determinedOutstandingWon: total, status: "KNOWN" };
}

export type GarmentPaymentShare = Readonly<{ itemId: string; itemSeq: number; amountWon: bigint }>;
export type GarmentPaymentSplit = Readonly<{ rule: GarmentAllocationRule; allocations: readonly GarmentPaymentShare[] }>;

const won = (value: bigint) => `${value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}원`;

function requireAmount(amountWon: bigint): void {
  if (typeof amountWon !== "bigint" || amountWon < 1n || amountWon > GARMENT_MAX_WON) {
    throw new GarmentSheetError("GARMENT_AMOUNT_INVALID", "받을 금액은 1원 이상이어야 합니다.");
  }
}

function requireSelection(itemIds: readonly string[]): void {
  if (itemIds.length === 0) throw new GarmentSheetError("GARMENT_SELECTION_INVALID", "옷을 한 벌 이상 고르세요.");
  if (new Set(itemIds).size !== itemIds.length) {
    throw new GarmentSheetError("GARMENT_SELECTION_INVALID", "같은 옷이 두 번 골라졌습니다.", itemIds.filter((id, index) => itemIds.indexOf(id) !== index));
  }
}

function positiveShares<T extends { itemId: string; itemSeq: number }>(candidates: readonly T[], shares: readonly bigint[]) {
  return candidates.flatMap((candidate, index) => shares[index] > 0n ? [{ candidate, amountWon: shares[index] }] : []);
}

/**
 * One payment allocation over the garments of its intake. With itemIds: exactly those garments (each must be active,
 * determined and still owing). Without: every determined garment still owing, in item_seq order. The amount must be
 * 1..Σ outstanding; exactly Σ outstanding pays every candidate its whole outstanding, less is split by
 * PROPORTIONAL_LAST_REMAINDER_V1 over the outstandings (capped by them). Garments that get 0 have no row.
 */
export function allocatePaymentToGarments(input: Readonly<{
  amountWon: bigint;
  garments: readonly GarmentLedgerState[];
  itemIds?: readonly string[];
}>): GarmentPaymentSplit {
  requireAmount(input.amountWon);
  const garments = [...input.garments].sort((left, right) => left.itemSeq - right.itemSeq);
  const byId = new Map(garments.map((garment) => [garment.itemId, garment]));
  if (byId.size !== garments.length) throw new GarmentSheetInputError("duplicate itemId in ledger states");
  const outstanding = (garment: GarmentLedgerState) => {
    if (garment.dueWon === null) return 0n;
    const left = garment.dueWon - garment.paidNetWon;
    return left > 0n ? left : 0n;
  };
  let candidates: GarmentLedgerState[];
  let rule: GarmentAllocationRule;
  if (input.itemIds !== undefined) {
    rule = GARMENT_SELECTED_RULE;
    requireSelection(input.itemIds);
    const missing = input.itemIds.filter((id) => !byId.has(id));
    if (missing.length) throw new GarmentSheetError("GARMENT_NOT_IN_INTAKE", "이 접수의 옷이 아닌 것이 골라졌습니다.", missing);
    const selected = garments.filter((garment) => input.itemIds!.includes(garment.itemId));
    const cancelled = selected.filter((garment) => garment.state === "CANCELLED").map((garment) => garment.itemId);
    if (cancelled.length) throw new GarmentSheetError("GARMENT_CANCELLED", "취소된 옷은 받을 수 없습니다.", cancelled);
    const undetermined = selected.filter((garment) => garment.state !== "DETERMINED" || garment.dueWon === null).map((garment) => garment.itemId);
    if (undetermined.length) {
      throw new GarmentSheetError("GARMENT_AMOUNT_UNDETERMINED", "금액이 정해지지 않은 옷은 받을 수 없습니다. 금액을 먼저 정하세요.", undetermined);
    }
    const settled = selected.filter((garment) => outstanding(garment) === 0n).map((garment) => garment.itemId);
    if (settled.length) throw new GarmentSheetError("GARMENT_ALREADY_SETTLED", "이미 다 받은 옷이 골라졌습니다.", settled);
    candidates = selected;
  } else {
    rule = GARMENT_SPLIT_ALGORITHM;
    const determined = garments.filter((garment) => garment.state === "DETERMINED" && garment.dueWon !== null);
    if (determined.length === 0) {
      throw new GarmentSheetError("GARMENT_NO_DETERMINED_AMOUNT", "금액이 정해진 옷이 없어 받을 수 없습니다. 금액을 먼저 정하세요.");
    }
    candidates = determined.filter((garment) => outstanding(garment) > 0n);
    if (candidates.length === 0) throw new GarmentSheetError("GARMENT_ALREADY_SETTLED", "금액이 정해진 옷은 이미 다 받았습니다.");
  }
  const owing = candidates.map(outstanding);
  const total = sum(owing);
  if (input.amountWon > total) {
    const waiting = garments.some((garment) => garment.state === "UNDETERMINED");
    throw new GarmentSheetError("GARMENT_PAYMENT_EXCEEDS_DUE", rule === GARMENT_SELECTED_RULE
      ? `고른 옷의 미수 ${won(total)}보다 많이 받을 수 없습니다.`
      : `금액이 정해진 옷의 미수 ${won(total)}보다 많이 받을 수 없습니다.${waiting ? " 금액 미정인 옷은 금액을 정한 뒤 받으세요." : ""}`,
    candidates.map((garment) => garment.itemId));
  }
  const shares = splitProportionalLastRemainder(input.amountWon, owing, owing);
  return Object.freeze({
    rule,
    allocations: Object.freeze(positiveShares(candidates, shares).map(({ candidate, amountWon }) =>
      Object.freeze({ itemId: candidate.itemId, itemSeq: candidate.itemSeq, amountWon }))),
  });
}

/** A garment row of the original PAYMENT allocation, with how much of it is already reversed. */
export type GarmentOriginalRow = Readonly<{
  itemAllocationId: string;
  itemId: string;
  itemSeq: number;
  amountWon: bigint;
  reversedWon: bigint;
}>;

export type GarmentReversalShare = Readonly<{ originalItemAllocationId: string; itemId: string; itemSeq: number; amountWon: bigint }>;
export type GarmentReversalSplit = Readonly<{
  /** null: the original allocation has no garment rows (intake-level legacy payment), so the reversal has none either. */
  rule: GarmentAllocationRule | null;
  allocations: readonly GarmentReversalShare[];
}>;

/**
 * A cancellation/refund of one original allocation. With itemIds: over those garments' original rows (each must still have
 * something left). Without: over every original row with something left. The amount must be 1..Σ remaining; it is split
 * by PROPORTIONAL_LAST_REMAINDER_V1 over the remaining amounts, capped by them (exactly Σ remaining reverses all of it).
 * An original without garment rows gets no garment rows (and refuses a garment selection).
 */
export function splitReversalToGarments(input: Readonly<{
  amountWon: bigint;
  originalRows: readonly GarmentOriginalRow[];
  itemIds?: readonly string[];
}>): GarmentReversalSplit {
  requireAmount(input.amountWon);
  const rows = [...input.originalRows].sort((left, right) => left.itemSeq - right.itemSeq);
  const byItem = new Map<string, GarmentOriginalRow>();
  for (const row of rows) {
    if (byItem.has(row.itemId)) throw new GarmentSheetInputError(`two original rows for garment ${row.itemId}`);
    requireWon(row.amountWon, "amountWon");
    requireWon(row.reversedWon, "reversedWon");
    if (row.amountWon < 1n || row.reversedWon > row.amountWon) throw new GarmentSheetInputError(`original row ${row.itemAllocationId} is inconsistent`);
    byItem.set(row.itemId, row);
  }
  if (rows.length === 0) {
    if (input.itemIds !== undefined) {
      throw new GarmentSheetError("GARMENT_REVERSAL_NOT_SPLIT", "이 결제는 옷별로 나뉘지 않은 접수 단위 결제라 옷을 골라 취소·환불할 수 없습니다.");
    }
    return Object.freeze({ rule: null, allocations: Object.freeze([]) });
  }
  const remaining = (row: GarmentOriginalRow) => row.amountWon - row.reversedWon;
  let candidates: GarmentOriginalRow[];
  let rule: GarmentAllocationRule;
  if (input.itemIds !== undefined) {
    rule = GARMENT_SELECTED_RULE;
    requireSelection(input.itemIds);
    const missing = input.itemIds.filter((id) => !byItem.has(id));
    if (missing.length) throw new GarmentSheetError("GARMENT_NOT_IN_ORIGINAL_PAYMENT", "원래 결제에 없는 옷이 골라졌습니다.", missing);
    candidates = rows.filter((row) => input.itemIds!.includes(row.itemId));
    const done = candidates.filter((row) => remaining(row) === 0n).map((row) => row.itemId);
    if (done.length) throw new GarmentSheetError("GARMENT_ALREADY_REVERSED", "이미 다 취소·환불한 옷이 골라졌습니다.", done);
  } else {
    rule = GARMENT_SPLIT_ALGORITHM;
    candidates = rows.filter((row) => remaining(row) > 0n);
    if (candidates.length === 0) throw new GarmentSheetError("GARMENT_ALREADY_REVERSED", "이 결제는 이미 다 취소·환불했습니다.");
  }
  const left = candidates.map(remaining);
  const total = sum(left);
  if (input.amountWon > total) {
    throw new GarmentSheetError("GARMENT_REVERSAL_EXCEEDS_PAID", `받은 금액 중 남은 ${won(total)}보다 많이 취소·환불할 수 없습니다.`,
      candidates.map((row) => row.itemId));
  }
  const shares = splitProportionalLastRemainder(input.amountWon, left, left);
  return Object.freeze({
    rule,
    allocations: Object.freeze(positiveShares(candidates, shares).map(({ candidate, amountWon }) => Object.freeze({
      originalItemAllocationId: candidate.itemAllocationId, itemId: candidate.itemId, itemSeq: candidate.itemSeq, amountWon }))),
  });
}
