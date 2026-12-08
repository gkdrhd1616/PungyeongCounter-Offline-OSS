// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * ("쿠폰은 그냥 사칙연산"): the checkout popup's coupons, stored only in the existing discount columns.
 * - A percent coupon is sent as the intake's discount rate (discount_basis_points and the derived amounts).
 * - A fixed-amount coupon (3, migration 055) is sent as an amount; the server keeps the rate at 0 and spreads
 *   the amount over the priced, non-repair work in proportion to list price.
 * There is no coupon table. One coupon at most, never together with the visit discount.
 *
 * 보고서 접-4 (흐름 6차, R41 '토글로 선택'·R51 '쿠폰은 그냥 사칙연산'): staff pick [% │ 원] and type the number; four
 * frequent values stay as one-press chips. The values stay inside what the save already accepts (intake-contracts:
 * checkoutDiscountBasisPoints 1–10,000, checkoutFixedDiscountWon ≥ 1): a whole percent 1–100, or 1–999,999,999원. The
 * request fields, the server pricing and what is stored are unchanged.
 */
/** The percent coupons that were the only choices before 접-4; a bare legacy draft rate is read only from these. */
export const CHECKOUT_COUPON_BASIS_POINTS = [500, 1_000, 1_500, 2_000, 3_000, 5_000] as const;
export type CheckoutCouponBasisPoints = number;
/** The fixed coupons that were the only choices before 접-4. */
export const CHECKOUT_FIXED_COUPON_WON = [1_000, 2_000, 3_000, 5_000, 10_000] as const;
export type CheckoutFixedCouponWon = number;

/** The chosen coupon: a percent rate, or a fixed amount. */
export type CheckoutCoupon =
  | { kind: "PERCENT"; basisPoints: CheckoutCouponBasisPoints }
  | { kind: "FIXED"; won: CheckoutFixedCouponWon };

/** 보고서 접-4: the frequent values kept as one-press chips (10%, 20%, 1,000원, 5,000원). */
export const CHECKOUT_COUPON_QUICK: readonly CheckoutCoupon[] = [
  { kind: "PERCENT", basisPoints: 1_000 }, { kind: "PERCENT", basisPoints: 2_000 },
  { kind: "FIXED", won: 1_000 }, { kind: "FIXED", won: 5_000 },
];

/** A whole percent 1–100, as basis points (100 per percent); the save accepts 1–10,000. */
export const CHECKOUT_COUPON_PERCENT_MAX = 100;
/** The largest fixed coupon typed in (9 digits, inside the save's int range). */
export const CHECKOUT_FIXED_COUPON_WON_MAX = 999_999_999;

export function isCheckoutCouponBasisPoints(value: unknown): value is CheckoutCouponBasisPoints {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= CHECKOUT_COUPON_PERCENT_MAX * 100 && value % 100 === 0;
}
export function isCheckoutFixedCouponWon(value: unknown): value is CheckoutFixedCouponWon {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= CHECKOUT_FIXED_COUPON_WON_MAX;
}

/**
 * 보고서 접-4: the typed number as a coupon of the chosen kind, or null (nothing typed, not a whole number, out of range).
 * Only surrounding spaces are dropped. A percent is plain digits; an amount is plain digits or correct 3-digit comma groups
 * ('4,000', '1,000,000'). A misplaced separator ('1,5', '1,00,00', '4,0000') or an inner space is refused, never read as
 * another number. Nothing is guessed or rounded.
 */
export function checkoutCouponFromInput(kind: CheckoutCoupon["kind"], text: string): CheckoutCoupon | null {
  const typed = text.trim();
  const wellFormed = kind === "PERCENT" ? /^\d{1,3}$/.test(typed) : /^(\d{1,9}|[1-9]\d{0,2}(,\d{3}){1,2})$/.test(typed);
  if (!wellFormed) return null;
  const value = Number(typed.replace(/,/g, ""));
  if (kind === "PERCENT") return isCheckoutCouponBasisPoints(value * 100) ? { kind: "PERCENT", basisPoints: value * 100 } : null;
  return isCheckoutFixedCouponWon(value) ? { kind: "FIXED", won: value } : null;
}

/**
 * 보고서 접-4: why a typed value picks nothing (it is not a whole number in range). (C-2): moved
 * here unchanged from the old typed-coupon field, so the 전체 할인 window's 금액 입력 says the same words.
 */
export function checkoutCouponInputError(kind: CheckoutCoupon["kind"]): string {
  return kind === "PERCENT" ? `1~${CHECKOUT_COUPON_PERCENT_MAX} 사이 정수(%)로 입력하세요.` : "1원 이상 정수 금액으로 입력하세요.";
}

/** A saved draft value: the object, or a bare rate saved before fixed coupons existed. Anything else is no coupon. */
export function readCheckoutCoupon(value: unknown): CheckoutCoupon | null {
  if (CHECKOUT_COUPON_BASIS_POINTS.some(choice => choice === value)) return { kind: "PERCENT", basisPoints: value as number };
  if (value === null || typeof value !== "object") return null;
  const coupon = value as { kind?: unknown; basisPoints?: unknown; won?: unknown };
  if (coupon.kind === "PERCENT" && isCheckoutCouponBasisPoints(coupon.basisPoints)) return { kind: "PERCENT", basisPoints: coupon.basisPoints };
  if (coupon.kind === "FIXED" && isCheckoutFixedCouponWon(coupon.won)) return { kind: "FIXED", won: coupon.won };
  return null;
}

export function sameCheckoutCoupon(left: CheckoutCoupon | null, right: CheckoutCoupon | null): boolean {
  if (left === null || right === null) return left === right;
  return left.kind === "PERCENT" ? right.kind === "PERCENT" && left.basisPoints === right.basisPoints
    : right.kind === "FIXED" && left.won === right.won;
}

export function checkoutCouponLabel(coupon: CheckoutCoupon): string {
  return coupon.kind === "PERCENT" ? `쿠폰 ${coupon.basisPoints / 100}% 할인` : `쿠폰 ${coupon.won.toLocaleString("ko-KR")}원 할인`;
}

/** The save or preview request field for the chosen coupon; nothing at all when none is chosen. */
export function checkoutCouponRequest(coupon: CheckoutCoupon | null):
  { checkoutDiscountBasisPoints: number } | { checkoutFixedDiscountWon: number } | Record<string, never> {
  if (coupon === null) return {};
  return coupon.kind === "PERCENT" ? { checkoutDiscountBasisPoints: coupon.basisPoints } : { checkoutFixedDiscountWon: coupon.won };
}

/** A saved intake whose discount is a fixed coupon (rate 0 with a discount): never shown as "매장 방문 할인 (0%)". */
export const FIXED_COUPON_DISCOUNT_LABEL = "정액 쿠폰 할인";
export function isSavedFixedCouponDiscount(intake: { discountBasisPoints: number; discountWon: number }): boolean {
  return intake.discountBasisPoints === 0 && intake.discountWon > 0;
}

/** Migration 055's refusal when a later price change would drop a fixed coupon share. */
export const FIXED_COUPON_PRICE_LOCKED_DB_CODE = "P0541";
/** A database error carrying that refusal (the raw driver error, before any service maps it). */
export function isFixedCouponPriceLockError(error: unknown): boolean {
  return error !== null && typeof error === "object" && "code" in error && String(error.code) === FIXED_COUPON_PRICE_LOCKED_DB_CODE;
}
export const FIXED_COUPON_PRICE_LOCKED_MESSAGE =
  "정액 쿠폰을 나눠 적용한 품목이라 가격을 바꾸지 않았습니다. 가격을 바꾸려면 접수를 취소하고 쿠폰을 다시 골라 접수해 주세요.";
