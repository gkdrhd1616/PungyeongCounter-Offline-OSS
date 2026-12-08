// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { PaymentLedgerEntry } from "@/domain/payment-contracts";

/**
 * 사업주 정정 (decisions): who wrote a native payment ledger row, as
 * the screens name it. The row's actor_role is the only source; nothing here reads a request body or changes a row.
 *
 * - ORDERHUB_PG: an external mobile payment record (not used here).
 * - ORDERHUB_MONEY: the OrderHub money-fact intake (C-1b, automatic; label "OrderHub 수납").
 * - LOCAL_API: a staff record at the counter (수납, or a cancellation or refund record).
 * Any other role keeps its stored name, as before.
 */
export const AUTOMATIC_PAYMENT_ACTOR_ROLES = ["ORDERHUB_PG", "ORDERHUB_MONEY"] as const;
export type AutomaticPaymentActorRole = (typeof AUTOMATIC_PAYMENT_ACTOR_ROLES)[number];

export function isAutomaticPaymentActorRole(role: string | null | undefined): role is AutomaticPaymentActorRole {
  return role === "ORDERHUB_PG" || role === "ORDERHUB_MONEY";
}

/** The card header and 수정 tab badge: '자동 기록 · 토스 모바일', '자동 기록 · OrderHub' or '직원 기록'. */
export function paymentEntrySourceBadge(actorRole: string): { automatic: boolean; text: string } {
  if (actorRole === "ORDERHUB_PG") return { automatic: true, text: "자동 기록 · 토스 모바일" };
  if (actorRole === "ORDERHUB_MONEY") return { automatic: true, text: "자동 기록 · OrderHub" };
  return { automatic: false, text: "직원 기록" };
}

/** The '기록 역할' line. A staff cancellation or refund is no longer called '직원 수납'. */
export function paymentEntryActorLabel(actorRole: string, operationKind: PaymentLedgerEntry["operationKind"]): string {
  if (actorRole === "ORDERHUB_PG") return "토스 모바일 결제";
  if (actorRole === "ORDERHUB_MONEY") return "OrderHub 수납";
  if (actorRole === "LOCAL_API") {
    return operationKind === "CANCELLATION" ? "직원 취소 기록" : operationKind === "REFUND" ? "직원 환불 기록" : "직원 수납";
  }
  return actorRole;
}

/** Shown wherever an automatic payment is corrected: what the correction does and does not do. */
export const AUTOMATIC_PAYMENT_CORRECTION_GUIDANCE =
  "원래 기록은 그대로 두고 취소·환불 기록을 더합니다 · 토스/OrderHub 결제 자체는 취소하지 않습니다 · 연결된 OrderHub 주문 결제 상태에 반영됩니다";

export type IntakePaymentRecordRow = {
  entry: PaymentLedgerEntry;
  source: { automatic: boolean; text: string };
  /** PAYMENT only: this intake's share less the cancellations and refunds of it that reach this intake. */
  remainingForIntakeWon: string | null;
  /** PAYMENT only: an automatic payment with something left on this intake ([이 자동 기록 정정]). */
  correctable: boolean;
};

/**
 * The 수정 tab's read-only '결제 기록 · N건' rows, from the one ledger detail read of the intake (GET
 * /api/payment-ledger/:id). That read already lists only rows with an allocation to this intake, so a reversal's
 * allocatedToThisIntakeWon is exactly what it took back from this intake. Pure; never below 0.
 */
export function intakePaymentRecordRows(entries: readonly PaymentLedgerEntry[]): IntakePaymentRecordRow[] {
  return entries.map((entry) => {
    const source = paymentEntrySourceBadge(entry.actorRole);
    if (entry.operationKind !== "PAYMENT") return { entry, source, remainingForIntakeWon: null, correctable: false };
    const reversed = entries.reduce((sum, other) => other.operationKind !== "PAYMENT" && other.originalPaymentId === entry.paymentId
      ? sum + BigInt(other.allocatedToThisIntakeWon) : sum, 0n);
    const remaining = BigInt(entry.allocatedToThisIntakeWon) - reversed;
    const remainingForIntakeWon = (remaining > 0n ? remaining : 0n).toString();
    return { entry, source, remainingForIntakeWon, correctable: source.automatic && remaining > 0n };
  });
}
