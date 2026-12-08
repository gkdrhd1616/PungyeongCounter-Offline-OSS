// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  formatConfirmedWithUndecided,
  formatIntakeCount,
  formatUndecidedPrice,
  PRICE_REVIEW_TERM,
  PRICE_UNDECIDED_TERM,
} from "@/domain/counter-terms";

/**
 * One price-meaning display (UI1-18, G-MONEY). Display only: it never stores,
 * rounds or charges money, and a starting/reference price never joins a total.
 * Amounts may arrive as numbers or the API's decimal integer text.
 */
export type WonValue = number | string | bigint;

export type PriceMeaning =
  | Readonly<{ kind: "CONFIRMED"; amountWon: WonValue }>
  | Readonly<{ kind: "INCLUDED_IN_GROUP" }>
  | Readonly<{ kind: "EXPLICIT_ZERO"; reason?: string | null }>
  | Readonly<{ kind: "UNDECIDED"; referenceWon?: WonValue | null }>;

export const PRICE_INCLUDED_IN_GROUP_TERM = "세트에 포함";
/** Difference against an undecided price is not a balance, refund or receivable. */
export const UNDECIDED_DIFFERENCE_TEXT = `— (${PRICE_UNDECIDED_TERM})`;
export const UNRECORDED_LEDGER_TERM = "원장 미기록";

function toWonBigInt(value: WonValue, label: string): bigint {
  let won: bigint;
  if (typeof value === "bigint") won = value;
  else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new RangeError(`${label}은 정수 원이어야 합니다.`);
    won = BigInt(value);
  } else {
    if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new RangeError(`${label}은 0 이상의 정수 원이어야 합니다.`);
    won = BigInt(value);
  }
  if (won < 0n) throw new RangeError(`${label}은 0 이상의 정수 원이어야 합니다.`);
  return won;
}

function wonText(value: WonValue, label: string): string {
  return `${toWonBigInt(value, label).toLocaleString("ko-KR")}원`;
}

/** A reference outside the safe range is dropped rather than shown as a different number. */
function safeReference(value: WonValue | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const won = toWonBigInt(value, "참고가");
  return won <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(won) : null;
}

export function formatPriceMeaning(meaning: PriceMeaning): string {
  switch (meaning.kind) {
    case "CONFIRMED":
      return wonText(meaning.amountWon, "확정 금액");
    case "INCLUDED_IN_GROUP":
      return PRICE_INCLUDED_IN_GROUP_TERM;
    case "EXPLICIT_ZERO": {
      const reason = meaning.reason?.trim();
      return reason ? `0원 · ${reason}` : "0원";
    }
    case "UNDECIDED":
      return formatUndecidedPrice(safeReference(meaning.referenceWon));
  }
}

/** Confirmed sum plus undecided count; references are never added to the sum. */
export function formatPriceMeaningTotal(input: {
  confirmedWon: WonValue;
  undecidedCount: number;
  referenceWon?: WonValue | null;
}): string {
  if (!Number.isSafeInteger(input.undecidedCount) || input.undecidedCount < 0) {
    throw new RangeError("미정 건수는 0 이상의 정수여야 합니다.");
  }
  if (input.undecidedCount === 0) return wonText(input.confirmedWon, "확정 금액");
  const confirmed = toWonBigInt(input.confirmedWon, "확정 금액");
  if (confirmed > BigInt(Number.MAX_SAFE_INTEGER)) {
    return `확정 ${confirmed.toLocaleString("ko-KR")}원 + 미정 ${formatIntakeCount(input.undecidedCount)}`;
  }
  return formatConfirmedWithUndecided(Number(confirmed), input.undecidedCount, safeReference(input.referenceWon));
}

/**
 * Intake header price meaning. Undecided is checked before a starting price:
 * an incomplete total has no reliable reference, while a complete total with a
 * starting price is shown only as '금액 미정 (참고 N원부터)'.
 */
export function intakeHeaderPriceMeaning(input: {
  totalWon: WonValue;
  pricingComplete: boolean;
  hasStartingPrice: boolean;
}): PriceMeaning {
  if (!input.pricingComplete) return { kind: "UNDECIDED" };
  if (input.hasStartingPrice) return { kind: "UNDECIDED", referenceWon: input.totalWon };
  return { kind: "CONFIRMED", amountWon: input.totalWon };
}

/** List cells must not crash on an out-of-contract amount; they ask for a check instead. */
export function formatIntakeHeaderAmount(input: Parameters<typeof intakeHeaderPriceMeaning>[0]): string {
  try {
    return formatPriceMeaning(intakeHeaderPriceMeaning(input));
  } catch (error) {
    if (error instanceof RangeError) return PRICE_REVIEW_TERM;
    throw error;
  }
}

/** Exclusion counts come from the server summary, never from the loaded page. */
export function formatTotalExclusionNote(input: { priceReviewIntakeCount: number; unrecordedIntakeCount: number }): string {
  return `${PRICE_REVIEW_TERM} ${formatIntakeCount(input.priceReviewIntakeCount)}·${UNRECORDED_LEDGER_TERM} ${formatIntakeCount(input.unrecordedIntakeCount)}은 합계에서 제외`;
}
