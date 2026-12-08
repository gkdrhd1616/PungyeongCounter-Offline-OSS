// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

import type { PaymentIntakeSummary } from "@/domain/payment-contracts";

// The same '12,000원' form as formatPaymentWon (payment-ledger), kept here so payment-ledger can import this module.
const formatPaymentWon = (value: string) => `${BigInt(value).toLocaleString("ko-KR")}원`;

/**
 * Money not received is '미수 N원'.
 * The display has three main words — '미수 N원', '받음 완료', '금액 미정' — and the old records only are '참고'.
 *
 * Display only. The ledger's own derived facts (`state`, `referenceBalanceWon`, `needsAttention`) stay exactly as the
 * server gives them, because card execution, payment posting, the handoff balance acknowledgement and the cancellation /
 * correction previews run on them. This function only reads them:
 * - The ledger's OUTSTANDING balance is '미수 {balance}'. That includes a native-ledger-only intake with no payment record
 * whose balance is its total; the words are the same as below.
 * - A confirmed Counter intake with no payment record, a decided price, the default old label (UNPAID) and an amount
 *   above 0 is '미수 {amount}' (before 결정 1 it read '원장 미기록 · 미수 아님'). Native flows never write the old label, so
 *   any other old label on an intake without a ledger record is an old record: '참고 · 이전 기록 …', never 미수.
 * - Settled or a confirmed 0원: '받음 완료'. An undecided or starting price: '금액 미정'.
 * - The rare cases where the money does not agree (more recorded than charged, reversals above payments, a cancelled
 *   intake's money, a price changed after money was recorded, an unconfirmed 0원) say '확인 필요 · …' instead of being
 *   folded into 미수 or 받음 완료. A cancelled intake with no money at all owes nothing.
 */
export type ReceivableDisplayKind = "OUTSTANDING" | "PAID" | "UNDECIDED" | "REFERENCE" | "CHECK" | "NONE";
export type ReceivableDisplay = Readonly<{ kind: ReceivableDisplayKind; text: string; outstandingWon: string | null }>;

/**
 * 흐름 8차 PR B: the wire shape when a read sends the server's own receivableDisplay result (a
 * list row or a lookup row). '미수' always carries its positive amount and nothing else does, so a screen never shows a
 * figure the server did not decide.
 */
export const receivableDisplaySchema = z.strictObject({
  kind: z.enum(["OUTSTANDING", "PAID", "UNDECIDED", "REFERENCE", "CHECK", "NONE"]),
  text: z.string().min(1).max(80),
  outstandingWon: z.string().regex(/^[1-9][0-9]*$/).nullable(),
}).refine((value) => (value.kind === "OUTSTANDING") === (value.outstandingWon !== null), "미수 금액은 미수 표시에만 있습니다.");

export type ReceivableSummary = Pick<PaymentIntakeSummary,
  "intakeState" | "totalWon" | "pricingComplete" | "pricingHasStartingPrice" | "legacyPaymentState" | "paymentCount"
  | "referenceBalanceWon" | "state" | "reviewReasons">;

export const RECEIVABLE_PAID_TERM = "받음 완료";
export const RECEIVABLE_UNDECIDED_TERM = "금액 미정";
export const RECEIVABLE_REFERENCE_PREFIX = "참고 · 이전 기록";

const LEGACY_REFERENCE_LABELS: Record<Exclude<PaymentIntakeSummary["legacyPaymentState"], "UNPAID">, string> = {
  PARTIAL: "부분결제", PAID: "결제완료", REFUNDED: "환불",
};

const outstanding = (won: string): ReceivableDisplay => ({ kind: "OUTSTANDING", text: `미수 ${formatPaymentWon(won)}`, outstandingWon: won });
const check = (why: string): ReceivableDisplay => ({ kind: "CHECK", text: `확인 필요 · ${why}`, outstandingWon: null });
const undecided = (summary: Pick<ReceivableSummary, "pricingComplete" | "pricingHasStartingPrice">) =>
  !summary.pricingComplete || summary.pricingHasStartingPrice;

export function receivableDisplay(summary: ReceivableSummary): ReceivableDisplay {
  switch (summary.state) {
    case "OUTSTANDING":
      return summary.referenceBalanceWon !== null && BigInt(summary.referenceBalanceWon) > 0n
        ? outstanding(summary.referenceBalanceWon) : check("잔액을 다시 확인하세요");
    case "SETTLED":
    case "NO_CHARGE":
      return { kind: "PAID", text: RECEIVABLE_PAID_TERM, outstandingWon: null };
    case "OVERPAID":
      return check("받은 기록이 접수 금액보다 많음");
    case "LEDGER_REVIEW":
      return check("취소·환불 기록이 결제보다 많음");
    case "CANCELLED_REVIEW":
      return check("취소 접수의 금전 기록");
    case "PRICE_REVIEW":
      return undecided(summary) ? { kind: "UNDECIDED", text: RECEIVABLE_UNDECIDED_TERM, outstandingWon: null }
        : check("가격이 바뀐 뒤의 결제 기준");
    case "UNRECORDED":
      break;
  }
  // No payment record (UNRECORDED). An undecided price comes first: nothing can be owed before the price is decided.
  if (undecided(summary)) return { kind: "UNDECIDED", text: RECEIVABLE_UNDECIDED_TERM, outstandingWon: null };
  if (summary.legacyPaymentState !== "UNPAID") {
    return { kind: "REFERENCE", text: `${RECEIVABLE_REFERENCE_PREFIX} ${LEGACY_REFERENCE_LABELS[summary.legacyPaymentState]}`, outstandingWon: null };
  }
  if (summary.intakeState !== "CONFIRMED") return { kind: "NONE", text: "취소 접수 · 받을 돈 없음", outstandingWon: null };
  if (summary.reviewReasons.includes("PRICE_SNAPSHOT_CHANGED")) return check("가격이 바뀐 접수");
  if (BigInt(summary.totalWon) > 0n) return outstanding(BigInt(summary.totalWon).toString());
  return check("0원 접수 · 0원 확인 전");
}

/**
 * 흐름 8차 PR B 2부: a customer row's '미수 N원' from the server's per-customer receivableTotalWon. Only a positive,
 * well-formed amount shows; nothing owed, a missing (unread or older) value or anything malformed shows nothing, so a
 * row never reads '미수 0원' or a guess.
 */
export function customerReceivableBadge(receivableTotalWon: string | undefined): string | null {
  return receivableTotalWon !== undefined && /^[1-9][0-9]*$/.test(receivableTotalWon) ? `미수 ${formatPaymentWon(receivableTotalWon)}` : null;
}

/** The '미수 합계' of a list: the sum of every displayed 미수 (never a guessed or a reference amount). */
export function receivableTotalWon(items: readonly ReceivableSummary[]): string {
  let total = 0n;
  for (const item of items) {
    const won = receivableDisplay(item).outstandingWon;
    if (won !== null) total += BigInt(won);
  }
  return total.toString();
}
