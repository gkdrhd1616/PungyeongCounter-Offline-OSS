// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type {
  PaymentIntakeSummary,
  PaymentLedgerSummary,
  PaymentReadState,
  PaymentReviewReason,
} from "@/domain/payment-contracts";
import { receivableTotalWon } from "@/domain/receivable-display";

type PaymentReadFacts = Pick<PaymentIntakeSummary,
  "intakeState" | "totalWon" | "pricingComplete" | "pricingHasStartingPrice"
  | "paymentCount" | "receivedWon" | "cancelledWon" | "refundedWon" | "pricingSnapshotChanged"
  | "noChargeConfirmed"
>;
type PaymentDerivedFacts = Pick<PaymentIntakeSummary,
  "netRecordedWon" | "referenceBalanceWon" | "state" | "reviewReasons" | "needsAttention"
>;
/**
 * nativeLedgerOnly is the server's own
 * read that this intake has no money from before the native ledger: Counter created it (the Counter intake number
 * LC-<date>-<its own id>, which every Counter create path issues and the retired EasyHara bootstrap never did) after the
 * store's switch instant (the COUNTER_NATIVE_LEDGER_FROM setting), it carries no old
 * payment label (UNPAID) and no unresolved 반영 대기 hold. Absent or false keeps the earlier reading. It is for Counter's
 * own screens: it cannot rule out a payment a store device recorded and has not sent yet, so F5 to OrderHub and C-1b's
 * first-record check do not use it.
 */
export type PaymentReadOrigin = { nativeLedgerOnly?: boolean };

export function derivePaymentReadFacts(input: PaymentReadFacts, origin: PaymentReadOrigin = {}): PaymentDerivedFacts {
  const net = BigInt(input.receivedWon) - BigInt(input.cancelledWon) - BigInt(input.refundedWon);
  const total = BigInt(input.totalWon);
  const reviewReasons: PaymentReviewReason[] = [];
  let state: PaymentReadState;
  let referenceBalanceWon: string | null = null;

  if (!input.pricingComplete) reviewReasons.push("PRICE_NOT_CONFIRMED");
  if (input.pricingHasStartingPrice) reviewReasons.push("STARTING_PRICE");
  if (input.pricingSnapshotChanged) reviewReasons.push("PRICE_SNAPSHOT_CHANGED");

  if (net < 0n) {
    reviewReasons.push("NEGATIVE_NET");
    state = "LEDGER_REVIEW";
  } else if (input.noChargeConfirmed === true && input.intakeState === "CONFIRMED"
    && input.paymentCount === 0 && total === 0n && net === 0n && reviewReasons.length === 0) {
    state = "NO_CHARGE";
    referenceBalanceWon = "0";
  } else if (input.paymentCount === 0 && !(origin.nativeLedgerOnly === true && input.intakeState === "CONFIRMED"
    && reviewReasons.length === 0 && total > 0n)) {
    // A legacy PAID/UNPAID label is not an actual payment or a known zero. A native-ledger-only confirmed intake with a
    // decided positive charge is the one exception: nothing recorded means nothing received, so it falls through to the
    // reference balance below (OUTSTANDING, balance = total). Undecided or starting prices, a cancelled intake and a zero
    // charge (its own 0원 confirmation) keep this reading.
    reviewReasons.push("NO_NATIVE_PAYMENT");
    state = "UNRECORDED";
  } else if (input.intakeState === "CANCELLED") {
    // Cancellation is an operational fact, not a financial adjustment. Until
    // a native charge-adjustment ledger exists, do not invent either a debt
    // or a refund obligation from the old intake total.
    reviewReasons.push("CANCELLED_INTAKE");
    state = "CANCELLED_REVIEW";
  } else if (reviewReasons.length > 0) {
    state = "PRICE_REVIEW";
  } else {
    // This is a reference calculation against the current price, not a new
    // charge or authorization to collect/refund money.
    referenceBalanceWon = (total - net).toString();
    if (net > total) {
      reviewReasons.push("OVERPAYMENT");
      state = "OVERPAID";
    } else if (total === 0n && net === 0n) {
      state = "NO_CHARGE";
    } else {
      state = net === total ? "SETTLED" : "OUTSTANDING";
    }
  }

  return {
    netRecordedWon: net.toString(),
    referenceBalanceWon,
    state,
    reviewReasons,
    needsAttention: !["SETTLED", "NO_CHARGE"].includes(state),
  };
}

/** The price reasons behind '가격 확인 필요' (priceReviewIntakeCount). */
const PRICE_REVIEW_REASONS: readonly PaymentReviewReason[] = ["PRICE_NOT_CONFIRMED", "STARTING_PRICE", "PRICE_SNAPSHOT_CHANGED"];

/**
 * the summary's two record facts as predicates, so a list of exactly the intakes a
 * count names (오늘 '확인할 것') filters with the same rule the count was made with and can never drift from it.
 */
export function isPriceReviewIntake(item: Pick<PaymentIntakeSummary, "reviewReasons">): boolean {
  return item.reviewReasons.some((reason) => PRICE_REVIEW_REASONS.includes(reason));
}

/** '받은 기록 없음': no native payment record (unrecordedIntakeCount). */
export function isUnrecordedIntake(item: Pick<PaymentIntakeSummary, "state">): boolean {
  return item.state === "UNRECORDED";
}

export function summarizePaymentIntakes(items: PaymentIntakeSummary[]): PaymentLedgerSummary {
  let received = 0n;
  let reversed = 0n;
  let net = 0n;
  let outstanding = 0n;
  for (const item of items) {
    received += BigInt(item.receivedWon);
    reversed += BigInt(item.cancelledWon) + BigInt(item.refundedWon);
    net += BigInt(item.netRecordedWon);
    if (item.referenceBalanceWon !== null && BigInt(item.referenceBalanceWon) > 0n) {
      outstanding += BigInt(item.referenceBalanceWon);
    }
  }
  return {
    intakeCount: items.length,
    unrecordedIntakeCount: items.filter(isUnrecordedIntake).length,
    attentionIntakeCount: items.filter((item) => item.needsAttention).length,
    priceReviewIntakeCount: items.filter(isPriceReviewIntake).length,
    receivedWon: received.toString(),
    reversedWon: reversed.toString(),
    netRecordedWon: net.toString(),
    referenceOutstandingWon: outstanding.toString(),
    // 결정 1 (흐름 8차): display only — the sum of every '미수 N원' the list shows (receivableDisplay). The ledger's own
    // referenceOutstandingWon above is unchanged.
    receivableTotalWon: receivableTotalWon(items),
  };
}

export function formatPaymentWon(value: string | null): string {
  return value === null ? "확인 필요" : `${BigInt(value).toLocaleString("ko-KR")}원`;
}
