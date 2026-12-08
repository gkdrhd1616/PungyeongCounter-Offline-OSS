// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from "node:crypto";
import { planCheckoutDiscount, type CheckoutDiscountGarment, type PaymentCheckoutDiscount } from "@/domain/checkout-discount-plan";
import { garmentOutstanding } from "@/domain/garment-sheet/money";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { readGarmentLedgerBasis } from "@/server/garment-sheet-ledger";

/**
 * 결제 팝업 직원 할인 (decision ). Runs inside PaymentPostingCore.post, after the store,
 * customer and intake locks and the pre-discount price fingerprint and ledger revision checks, and before the payment
 * itself is checked and written: the discount and the payment commit together or not at all (the discount row's key to
 * its payment header is checked at commit, schema step e2-0017). Nothing here runs on a read, a preview or a close.
 * The garments are exactly the ones the payment pays (decision ①). Refused before any write (fail closed), with the
 * reason staff see: a process (MULTI_PROCESS) garment, a product group or service fee intake, a price not decided yet
 * (undecided, or a 부터 price still open) or imported, a fixed coupon or discount rule intake (decision ③ keeps its
 * lock), a garment that already took the popup discount, a garment whose outstanding is unknown, and a discount above
 * what a garment still owes (decision ②). A 부터 garment whose price was confirmed (출고's price step) is an ordinary
 * garment: only the open price is refused, never the catalog's former 부터. No price lock of its own:
 * a later price change of a discounted garment meets only the existing guards and payment protection.
 */
const READY_SQL = "SELECT to_regclass('public.native_item_checkout_discounts') IS NOT NULL AS ready";

type ItemRow = {
  item_id: string; item_seq: number; item_name: string;
  list_won: number | null; discount_won: number | null; final_won: number | null;
  price_status: string | null; starting: boolean | null; cancelled: boolean; has_process: boolean; discounted: boolean;
  share_locked: boolean; intake_state: string; intake_cancelled: boolean; service_fee_won: number; rate: number;
  has_groups: boolean; discount_kind: string | null;
};
const itemsSql = (ready: boolean) => `SELECT i.id AS item_id,i.item_seq,i.item_name,
    i.list_price_won_snapshot AS list_won,i.discount_won_snapshot AS discount_won,i.final_price_won_snapshot AS final_won,
    i.price_status_snapshot AS price_status,i.price_is_starting_snapshot AS starting,i.cancelled_at IS NOT NULL AS cancelled,
    EXISTS(SELECT 1 FROM native_item_process_lines p WHERE p.store_id=i.store_id AND p.intake_id=i.intake_id AND p.item_id=i.id) AS has_process,
    ${ready ? "EXISTS(SELECT 1 FROM native_item_checkout_discounts x WHERE x.store_id=i.store_id AND x.item_id=i.id)" : "false"} AS discounted,
    COALESCE(native_discount_share_item_locked(i),false) AS share_locked,
    h.intake_state::text AS intake_state,h.cancelled_at IS NOT NULL AS intake_cancelled,h.service_fee_won,
    h.discount_basis_points AS rate,
    EXISTS(SELECT 1 FROM native_intake_product_groups g WHERE g.store_id=h.store_id AND g.intake_id=h.id) AS has_groups,
    (SELECT f.discount_kind FROM native_intake_discount_facts f WHERE f.store_id=h.store_id AND f.intake_id=h.id) AS discount_kind
  FROM laundry_items i JOIN laundry_intakes h ON h.store_id=i.store_id AND h.id=i.intake_id
  WHERE i.store_id=$1::uuid AND i.intake_id=$2::uuid ORDER BY i.item_seq,i.id`;

function fail(code: string, message: string, status = 409): never {
  throw new IntakeServiceError(code, message, status);
}

/** Why this garment cannot take the popup discount, or null. The same words on the read and in the refusal. */
export function checkoutDiscountBlockedReason(row: ItemRow, ready: boolean): string | null {
  if (!ready) return "결제 팝업 할인 기록 준비가 필요합니다.";
  if (row.intake_state !== "CONFIRMED" || row.intake_cancelled) return "확정된 접수만 할인할 수 있습니다.";
  if (row.cancelled) return "취소된 품목입니다.";
  if (row.discounted) return "이미 결제 팝업 할인을 받은 품목입니다.";
  if (Number(row.service_fee_won) !== 0) return "접수 단위 요금(배송비 등)이 있는 접수는 결제 팝업 할인을 아직 지원하지 않습니다.";
  if (row.has_groups) return "상품군이 있는 접수는 결제 팝업 할인을 아직 지원하지 않습니다.";
  if (row.discount_kind === "FIXED_COUPON" || (Number(row.rate) === 0 && Number(row.discount_won ?? 0) > 0) || row.share_locked) {
    return "고정 쿠폰이나 할인 규칙으로 이미 할인된 품목이라 추가 할인할 수 없습니다.";
  }
  if (row.has_process || row.price_status === "MULTI_PROCESS") return "공정별 금액 품목은 결제 팝업 할인을 아직 지원하지 않습니다.";
  if (row.price_status === "EZHARA_IMPORTED") return "이지하라에서 가져온 가격은 할인할 수 없습니다.";
  if (row.list_won === null || row.discount_won === null || row.final_won === null) return "가격이 아직 정해지지 않은 품목입니다.";
  // The snapshot's own flag, which 출고's price step clears when it confirms the price; never the catalog's former 부터.
  if (row.starting !== false) return "시작가(‘~부터’) 가격이 아직 정해지지 않은 품목입니다. 가격을 정한 뒤 할인할 수 있습니다.";
  if (Number(row.final_won) <= 0) return "0원 품목은 할인할 수 없습니다.";
  return null;
}

async function ready(tx: QueryExecutor): Promise<boolean> {
  return (await tx.query<{ ready: boolean }>(READY_SQL)).rows[0]?.ready === true;
}

/** The read the payment popup previews from (GET only, no write). */
export async function readCheckoutDiscountItems(tx: QueryExecutor, storeId: string, intakeId: string): Promise<
  Array<{ itemId: string; finalPriceWon: string | null; blockedReason: string | null }>
> {
  const isReady = await ready(tx);
  const rows = (await tx.query<ItemRow>(itemsSql(isReady), [storeId, intakeId])).rows;
  return rows.map((row) => ({ itemId: row.item_id, finalPriceWon: row.final_won === null ? null : String(row.final_won),
    blockedReason: checkoutDiscountBlockedReason(row, isReady) }));
}

type Allocation = Readonly<{ intakeId: string; itemIds?: readonly string[] }>;

/**
 * Records the popup discount of one payment, under the caller's locks, in the caller's transaction. The caller re-reads
 * the payment context afterwards (new totals and fingerprints) and checks and writes the payment as usual.
 */
export async function applyCheckoutDiscount(tx: QueryExecutor, storeId: string, input: Readonly<{
  operationKey: string; requestSha256: string; customerId: string;
  allocations: readonly Allocation[]; discount: PaymentCheckoutDiscount;
}>): Promise<void> {
  const isReady = await ready(tx);
  if (!isReady) fail("PAYMENT_DISCOUNT_NOT_READY", "결제 팝업 할인 기록 준비가 필요합니다. 보낸 저장 요청을 보관해 주세요.", 503);
  const garments: CheckoutDiscountGarment[] = [];
  const rowsByIntake = new Map<string, Map<string, ItemRow>>();
  for (const allocation of input.allocations) {
    if (!allocation.itemIds?.length) fail("PAYMENT_DISCOUNT_TARGET_INVALID", "할인은 출고에서 고른 품목을 결제할 때만 쓸 수 있습니다.", 400);
    await tx.query("SELECT id FROM laundry_items WHERE store_id=$1::uuid AND intake_id=$2::uuid ORDER BY id FOR UPDATE",
      [storeId, allocation.intakeId]);
    const rows = (await tx.query<ItemRow>(itemsSql(true), [storeId, allocation.intakeId])).rows;
    const byId = new Map(rows.map((row) => [row.item_id, row]));
    rowsByIntake.set(allocation.intakeId, byId);
    const basis = await readGarmentLedgerBasis(tx, storeId, allocation.intakeId);
    const chosen = allocation.itemIds.map((itemId) => byId.get(itemId));
    if (chosen.some((row) => !row)) fail("PAYMENT_DISCOUNT_TARGET_INVALID", "결제하는 품목을 찾을 수 없습니다. 최신 내용을 확인해 주세요.", 404);
    for (const row of (chosen as ItemRow[]).sort((left, right) => left.item_seq - right.item_seq)) {
      const blocked = checkoutDiscountBlockedReason(row, true);
      if (blocked) fail("PAYMENT_DISCOUNT_REFUSED", `‘${row.item_name}’: ${blocked}`);
      const state = basis.status === "READY" ? basis.states.find((entry) => entry.itemId === row.item_id) : undefined;
      const outstanding = state && basis.status === "READY" ? garmentOutstanding(state, basis.intakeLevelNetWon) : null;
      // No fee share here (no service fee, no product group): the garment's due is its own final price.
      if (!state || !outstanding || outstanding.status !== "KNOWN" || outstanding.outstandingWon === null
        || state.dueWon !== BigInt(row.final_won!)) {
        fail("PAYMENT_DISCOUNT_REFUSED", `‘${row.item_name}’: 남은 금액을 정할 수 없어 할인할 수 없습니다.`);
      }
      garments.push({ intakeId: allocation.intakeId, itemId: row.item_id, label: row.item_name,
        finalPriceWon: BigInt(row.final_won!), outstandingWon: outstanding.outstandingWon });
    }
  }
  const requested = input.discount.items;
  if (requested.length !== garments.length || requested.some((item, index) =>
    item.intakeId !== garments[index].intakeId || item.itemId !== garments[index].itemId)) {
    fail("PAYMENT_DISCOUNT_TARGET_INVALID", "할인 대상은 이번에 결제하는 품목과 같아야 합니다. 결제 창을 다시 열어 주세요.", 400);
  }
  const plan = planCheckoutDiscount(input.discount.coupon, garments);
  if (!plan.ok) fail("PAYMENT_DISCOUNT_REFUSED", plan.error);
  if (plan.items.some((item, index) => item.discountWon !== BigInt(requested[index].discountWon))) {
    fail("PAYMENT_DISCOUNT_STALE", "가격이나 남은 금액이 바뀌어 할인 금액이 달라졌습니다. 결제 창을 다시 열어 확인해 주세요.");
  }
  for (const allocation of input.allocations) {
    const lines = plan.items.filter((item) => item.intakeId === allocation.intakeId && item.discountWon > 0n);
    const total = lines.reduce((sum, item) => sum + item.discountWon, 0n);
    if (total === 0n) continue;
    const intake = (await tx.query<{ version: string; subtotal_won: number; discount_won: number; service_fee_won: number; total_won: number }>(
      `SELECT version::text,subtotal_won,discount_won,service_fee_won,total_won FROM laundry_intakes
        WHERE store_id=$1::uuid AND customer_id=$2::uuid AND id=$3::uuid`, [storeId, input.customerId, allocation.intakeId])).rows[0];
    if (!intake) fail("PAYMENT_TARGET_NOT_FOUND", "결제 대상 접수를 찾을 수 없습니다.", 404);
    const beforePrice = [intake.subtotal_won, intake.discount_won, intake.service_fee_won, intake.total_won].map(Number);
    if (BigInt(beforePrice[3]) < total) fail("PAYMENT_DISCOUNT_REFUSED", "할인 금액이 접수 금액보다 큽니다.");
    const afterPrice = [beforePrice[0], beforePrice[1] + Number(total), beforePrice[2], beforePrice[3] - Number(total)];
    const id = randomUUID();
    const beforeVersion = BigInt(intake.version), afterVersion = beforeVersion + 1n;
    const operationKey = `checkout-discount:${createHash("sha256").update(`${input.operationKey}:${allocation.intakeId}`).digest("hex")}`;
    await tx.query(`INSERT INTO native_intake_checkout_discounts(store_id,id,intake_id,customer_id,operation_key,payment_operation_key,
        before_version,after_version,before_price,after_price,choice,total_discount_won)
      VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::bigint,$8::bigint,$9::jsonb,$10::jsonb,$11::jsonb,$12::bigint)`,
    [storeId, id, allocation.intakeId, input.customerId, operationKey, input.operationKey, beforeVersion.toString(), afterVersion.toString(),
      JSON.stringify(beforePrice), JSON.stringify(afterPrice),
      JSON.stringify({ coupon: input.discount.coupon, paymentRequestSha256: input.requestSha256 }), total.toString()]);
    const rows = rowsByIntake.get(allocation.intakeId)!;
    for (const line of lines) {
      const row = rows.get(line.itemId)!;
      const before = [Number(row.list_won), Number(row.discount_won), Number(row.final_won)];
      const after = [before[0], before[1] + Number(line.discountWon), before[2] - Number(line.discountWon)];
      await tx.query(`INSERT INTO native_item_checkout_discounts(store_id,item_id,discount_id,intake_id,before_item,after_item,discount_won)
        VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::jsonb,$6::jsonb,$7::bigint)`,
      [storeId, line.itemId, id, allocation.intakeId, JSON.stringify(before), JSON.stringify(after), line.discountWon.toString()]);
      const updated = await tx.query<{ id: string }>(`UPDATE laundry_items SET discount_won_snapshot=$4,final_price_won_snapshot=$5,
          updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 microsecond')
        WHERE store_id=$1::uuid AND intake_id=$2::uuid AND id=$3::uuid RETURNING id`,
      [storeId, allocation.intakeId, line.itemId, after[1], after[2]]);
      if (updated.rows.length !== 1) fail("PAYMENT_DISCOUNT_DATA_INVALID", "할인 결과를 확인하지 못했습니다.", 500);
    }
    const updated = await tx.query<{ id: string }>(`UPDATE laundry_intakes SET discount_won=$4,total_won=$5,version=$6::bigint,
        updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 microsecond')
      WHERE store_id=$1::uuid AND customer_id=$2::uuid AND id=$3::uuid RETURNING id`,
    [storeId, input.customerId, allocation.intakeId, afterPrice[1], afterPrice[3], afterVersion.toString()]);
    if (updated.rows.length !== 1) fail("PAYMENT_DISCOUNT_DATA_INVALID", "할인 결과를 확인하지 못했습니다.", 500);
  }
}

/** The DB refusals of e2-0017 (and the fixed coupon lock) in staff words; anything else is passed on as it is. */
export function checkoutDiscountDatabaseError(error: unknown): unknown {
  const code = (error as { code?: unknown })?.code;
  if (code === "P0571" || code === "P0541") {
    return new IntakeServiceError("PAYMENT_DISCOUNT_REFUSED", "이 품목은 결제 팝업 할인을 기록할 수 없습니다. 최신 내용을 확인해 주세요.", 409);
  }
  return error;
}
