// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { splitProportionalLastRemainder } from "@/domain/garment-sheet/money";
import { paymentMoneySchema } from "@/domain/payment-contracts";

/**
 * 결제 팝업 직원 할인 (decision on 's condition ). The popup's discount
 * window picks one coupon (a percent or a fixed amount); this module turns it into a discount per garment picked at
 * 출고. The popup only previews it: nothing is written until the payment itself is confirmed, and the server computes it
 * again from the coupon and the garments' current prices inside the payment transaction (equal or refused).
 * - PERCENT: each garment's discount is round(final price × basis points / 10,000), half up.
 * - FIXED: the amount is split over the garments in proportion to their final prices, the remainder on the last one
 *   (PROPORTIONAL_LAST_REMAINDER_V1, the garment ledger's own split), and may not exceed their total.
 * - A garment's discount may never exceed what it still owes (decision ②): the request is refused, the money already
 *   received and any refund stay as they are.
 * The garments are taken in the payment's order: its allocations in request order, each allocation's garments by item_seq.
 */
export const checkoutDiscountCouponSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PERCENT"), basisPoints: z.number().int().min(1).max(10_000) }).strict(),
  z.object({ kind: z.literal("FIXED"), won: z.number().int().min(1).max(999_999_999) }).strict(),
]);
export type CheckoutDiscountCouponInput = z.infer<typeof checkoutDiscountCouponSchema>;

/** The request part: the coupon and, for every garment the payment pays (all of them, in order), its discount. */
export const paymentCheckoutDiscountSchema = z.object({
  coupon: checkoutDiscountCouponSchema,
  items: z.array(z.object({ intakeId: z.uuid(), itemId: z.uuid(), discountWon: paymentMoneySchema }).strict()).min(1).max(100),
}).strict();
export type PaymentCheckoutDiscount = z.infer<typeof paymentCheckoutDiscountSchema>;

export type CheckoutDiscountGarment = Readonly<{
  intakeId: string; itemId: string; label: string;
  /** The garment's current final price (laundry_items.final_price_won_snapshot). */
  finalPriceWon: bigint;
  /** What the garment still owes now (the garment ledger's KNOWN outstanding). */
  outstandingWon: bigint;
}>;
export type CheckoutDiscountPlan =
  | Readonly<{ ok: true; items: readonly Readonly<{ intakeId: string; itemId: string; discountWon: bigint }>[]; totalWon: bigint }>
  | Readonly<{ ok: false; error: string }>;

export function planCheckoutDiscount(coupon: CheckoutDiscountCouponInput, garments: readonly CheckoutDiscountGarment[]): CheckoutDiscountPlan {
  if (garments.length === 0) return { ok: false, error: "할인할 품목이 없습니다." };
  for (const garment of garments) {
    if (garment.finalPriceWon < 0n || garment.outstandingWon < 0n) return { ok: false, error: "품목 금액을 확인할 수 없어 할인할 수 없습니다." };
  }
  let amounts: bigint[];
  if (coupon.kind === "PERCENT") {
    const bps = BigInt(coupon.basisPoints);
    amounts = garments.map((garment) => (garment.finalPriceWon * bps + 5_000n) / 10_000n);
  } else {
    const won = BigInt(coupon.won);
    const total = garments.reduce((sum, garment) => sum + garment.finalPriceWon, 0n);
    if (won > total) return { ok: false, error: "할인 금액이 고른 품목 금액보다 큽니다." };
    amounts = splitProportionalLastRemainder(won, garments.map((garment) => garment.finalPriceWon));
  }
  for (const [index, garment] of garments.entries()) {
    if (amounts[index] > garment.outstandingWon) {
      return { ok: false, error: `할인 금액이 ‘${garment.label}’의 남은 금액보다 큽니다. 이미 받은 돈은 바꾸지 않습니다.` };
    }
  }
  const totalWon = amounts.reduce((sum, amount) => sum + amount, 0n);
  if (totalWon <= 0n) return { ok: false, error: "할인 금액이 0원입니다." };
  return { ok: true, totalWon,
    items: garments.map((garment, index) => ({ intakeId: garment.intakeId, itemId: garment.itemId, discountWon: amounts[index] })) };
}
