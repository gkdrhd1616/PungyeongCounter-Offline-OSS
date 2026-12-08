// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { PRICE_REVIEW_TERM } from "@/domain/counter-terms";
import { normalizeCustomerIdentityName } from "@/domain/customer-identity";
import type { IntakeProcessLine } from "@/domain/intake-contracts";
import { ITEM_ATTRIBUTE_LABELS } from "@/domain/item-attribute-ui";
import type { ItemAttributeSnapshot } from "@/domain/item-option-contracts";
import type { PaymentReadState } from "@/domain/payment-contracts";
import { formatPaymentWon } from "@/domain/payment-ledger";
import { PRICE_INCLUDED_IN_GROUP_TERM, UNRECORDED_LEDGER_TERM, formatPriceMeaning } from "@/domain/price-meaning-display";
import type { ReceivableDisplay } from "@/domain/receivable-display";

/**
 * Shared work-list columns.
 * Display only: nothing here reads, saves, selects or changes a price, payment or state.
 * 검수·완성 and 보관 use it since stage 1; 출고 joined in stage 2 (with #53's 완성 전 group).
 */

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;
export const LIST_DATE_CHECK_TERM = "날짜 확인 필요";
export const LIST_VALUE_MISSING = "—";

function weekdayOf(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return WEEKDAYS[date.getUTCDay()];
}

/** D5 date cell: '2026-10-20 (화)'. The key is already the store date from operational-item-groups. */
export function formatListGroupDate(dateKey: string): string {
  const weekday = weekdayOf(dateKey);
  return weekday ? `${dateKey} (${weekday})` : LIST_DATE_CHECK_TERM;
}

function utcDay(dateKey: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match || !weekdayOf(dateKey)) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000;
}

/**
 * 흐름 5차 1: how long the garments of a completion-date group have waited, by the store's calendar
 * dates (both keys are store dates): '오늘 완성' or '완성 후 N일'. Display only; null when either date is unreadable or the
 * group date is later than today (never a negative or guessed count).
 */
export function formatListCompletedSince(dateKey: string, todayKey: string | null | undefined): string | null {
  if (!todayKey) return null;
  const day = utcDay(dateKey);
  const today = utcDay(todayKey);
  if (day === null || today === null || day > today) return null;
  const days = today - day;
  return days === 0 ? "오늘 완성" : `완성 후 ${days.toLocaleString("ko-KR")}일`;
}

const receivedAtFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** D5 접수일시: 'MM-DD HH:mm' in store time (Asia/Seoul), the same zone as the group date. */
export function formatListReceivedAt(value: string | null | undefined): string {
  if (!value) return LIST_VALUE_MISSING;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return LIST_DATE_CHECK_TERM;
  const parts = receivedAtFormatter.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

/** D5 출고 예정: 'MM-DD(요일)'; a missing date stays '미정'. */
export function formatListDueDate(value: string | null): string {
  if (!value) return "미정";
  const weekday = weekdayOf(value);
  return weekday ? `${value.slice(5)}(${weekday})` : LIST_DATE_CHECK_TERM;
}

/**
 * 흐름 5차 3: in 출고, a completed garment whose 출고 예정 store date is before today reads
 * '예정일 지남' beside the date. Display only; nothing for a missing, unreadable or later date, or without today.
 */
export const LIST_DUE_PASSED_TERM = "예정일 지남";
export function isListDuePassed(value: string | null, todayKey: string | null | undefined): boolean {
  if (!value || !todayKey) return false;
  const day = utcDay(value);
  const today = utcDay(todayKey);
  return day !== null && today !== null && day < today;
}

/** D9: the last three digits are the part staff read; the front stays visible but small. */
export function splitListTag(tagLabel: string | null): Readonly<{ lead: string; tail: string }> | null {
  if (!tagLabel) return null;
  const match = /^(.*?)(\d{3})$/.exec(tagLabel);
  return match ? { lead: match[1], tail: match[2] } : { lead: "", tail: tagLabel };
}

/**
 * 7-2 A (D6 interim): no inspection record is saved yet, so every row reads '검수 기록 없음'.
 * Never '통과' (no record) and never '미검수' (confirmed items are not NOT_INSPECTED). Holds stay in
 * the state column. The 조회·검수 재구성 PR2 replaces only this function.
 */
export const LIST_INSPECTION_NO_RECORD = "검수 기록 없음";
export function formatListInspection(): string {
  return LIST_INSPECTION_NO_RECORD;
}

/**
 * The
 * list cell is one mark from the item's work state. '✕' while the item is still before inspection (NOT_INSPECTED), '○' once
 * it has moved past it (READY·IN_PROCESS·COMPLETED), '—' when the state is not known. The words stay in title and for
 * screen readers. It reads the work step only: no inspection record exists yet, so it never says '통과'.
 */
export type ListInspectionMark = Readonly<{ mark: "○" | "✕" | "—"; words: string }>;
export const LIST_INSPECTION_MARK_WORDS = Object.freeze({
  PASSED: "검수 단계 지남",
  BEFORE: "검수 전",
  UNKNOWN: "검수 단계 확인 필요",
});
export function listInspectionMark(workState: string | null | undefined): ListInspectionMark {
  if (workState === "NOT_INSPECTED") return { mark: "✕", words: LIST_INSPECTION_MARK_WORDS.BEFORE };
  if (workState === "READY" || workState === "IN_PROCESS" || workState === "COMPLETED") {
    return { mark: "○", words: LIST_INSPECTION_MARK_WORDS.PASSED };
  }
  return { mark: "—", words: LIST_INSPECTION_MARK_WORDS.UNKNOWN };
}

/** Item cell second line: saved identification facts and '검품: …' (7-2 A), never counted as an issue. */
export function listItemDetailLines(item: {
  attributes?: readonly ItemAttributeSnapshot[];
  colorOrFeatures?: string | null;
}): string[] {
  const attributes = item.attributes ?? [];
  const identification = attributes.filter((attribute) => attribute.kind !== "CONDITION")
    .map((attribute) => `${ITEM_ATTRIBUTE_LABELS[attribute.kind]}: ${attribute.name}`);
  const condition = attributes.filter((attribute) => attribute.kind === "CONDITION").map((attribute) => attribute.name);
  const memo = item.colorOrFeatures?.trim();
  return [
    ...(identification.length ? [identification.join(" · ")] : []),
    ...(condition.length ? [`${ITEM_ATTRIBUTE_LABELS.CONDITION}: ${condition.join(", ")}`] : []),
    ...(memo ? [`특징·메모: ${memo}`] : []),
  ];
}

/**
 * The 특징 column's short words. The
 * options chosen at intake (색·무늬·브랜드, then 검품) and the memo, names only, in that order; `title` keeps the
 * labelled lines of listItemDetailLines. Empty text when nothing was recorded. Display only.
 */
export function listFeatureText(item: Parameters<typeof listItemDetailLines>[0]): Readonly<{ text: string; title: string }> {
  const attributes = item.attributes ?? [];
  const memo = item.colorOrFeatures?.trim();
  const words = [
    ...attributes.filter((attribute) => attribute.kind !== "CONDITION").map((attribute) => attribute.name),
    ...attributes.filter((attribute) => attribute.kind === "CONDITION").map((attribute) => attribute.name),
    ...(memo ? [memo] : []),
  ];
  return { text: words.join(" · "), title: listItemDetailLines(item).join(" · ") };
}

/**
 * D7: base method on the first line, '+ 추가 공정' on the second. Names are the store's own saved
 * values; no method name is invented here. Without process lines the saved 처리내용 is shown.
 */
export function listMethodLines(processLines: readonly IntakeProcessLine[] | undefined, treatmentLabel: string): Readonly<{
  base: string;
  additional: string[];
}> {
  const lines = processLines ?? [];
  const base = lines.find((line) => line.role === "BASE");
  return {
    base: base?.laundryMethodName ?? treatmentLabel,
    additional: lines.filter((line) => line.role !== "BASE").map((line) => line.label),
  };
}

/** Saved per-item price facts from the read response (display only; never a write input). */
export type ListItemPriceFacts = Readonly<{
  /** Before visit discount. */
  listPriceWon: number | null;
  /** The item's applied amount after discount and corrections. */
  finalPriceWon: number | null;
  isStartingPrice: boolean | null;
  /** INCLUDED: base charge sits in an intact set price line. OTHER: any other set member. */
  productGroup: "NONE" | "INCLUDED" | "OTHER";
  /** The saved amount was outside the money contract; the cell asks for a check. */
  unreadable?: true;
}>;

export const LIST_SET_RECEIPT_CHECK_TERM = "세트 · 접수증에서 확인";

export type ListAmountDisplay = Readonly<
  | { kind: "CONFIRMED"; base: string | null; applied: string }
  | { kind: "INCLUDED_IN_GROUP" | "EXPLICIT_ZERO" | "UNDECIDED" | "SET_CHECK" | "REVIEW" | "MISSING"; text: string }
>;

function safeWon(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= 0;
}

/**
 * D12 (뜻 확인 4): base and applied amount per item. Confirmed, set-included, explicit 0원 and
 * undecided read differently; 0원 never shows a reason in the list; undecided never reads as 0원;
 * a set member never shows 0원 or an internal allocation.
 */
export function listAmountDisplay(facts: ListItemPriceFacts | undefined): ListAmountDisplay {
  if (!facts) return { kind: "MISSING", text: LIST_VALUE_MISSING };
  if (facts.productGroup === "INCLUDED") return { kind: "INCLUDED_IN_GROUP", text: PRICE_INCLUDED_IN_GROUP_TERM };
  if (facts.productGroup === "OTHER") return { kind: "SET_CHECK", text: LIST_SET_RECEIPT_CHECK_TERM };
  if (facts.unreadable) return { kind: "REVIEW", text: PRICE_REVIEW_TERM };
  const { listPriceWon, finalPriceWon } = facts;
  if (finalPriceWon === null) {
    return listPriceWon === null ? { kind: "UNDECIDED", text: formatPriceMeaning({ kind: "UNDECIDED" }) }
      : { kind: "REVIEW", text: PRICE_REVIEW_TERM };
  }
  if (!safeWon(finalPriceWon) || !safeWon(listPriceWon) || finalPriceWon > listPriceWon) {
    return { kind: "REVIEW", text: PRICE_REVIEW_TERM };
  }
  if (facts.isStartingPrice) {
    return { kind: "UNDECIDED", text: formatPriceMeaning({ kind: "UNDECIDED", referenceWon: finalPriceWon }) };
  }
  if (listPriceWon === 0) return { kind: "EXPLICIT_ZERO", text: formatPriceMeaning({ kind: "EXPLICIT_ZERO" }) };
  const applied = formatPriceMeaning({ kind: "CONFIRMED", amountWon: finalPriceWon });
  return {
    kind: "CONFIRMED",
    base: listPriceWon === finalPriceWon ? null : formatPriceMeaning({ kind: "CONFIRMED", amountWon: listPriceWon }),
    applied,
  };
}

/**
 * The list's amount cell on one short line. The amount that
 * counts is the text; the base price ('기본 N원'), the reference ('참고 N원부터') and the long words go to `title`. The
 * meanings stay apart: 확정 'N원', 세트 '세트에 포함', 세트 기타 '세트', 명시적 '0원', 미정 '미정', 확인 '가격 확인', 없음 '—'.
 * `kind` is listAmountDisplay's, unchanged.
 */
export const LIST_AMOUNT_SHORT_TERMS = Object.freeze({
  SET_CHECK: "세트",
  UNDECIDED: "미정",
});
export type ListAmountShort = Readonly<{ kind: ListAmountDisplay["kind"]; text: string; title: string; discounted: boolean }>;
export function listAmountShort(facts: ListItemPriceFacts | undefined): ListAmountShort {
  const display = listAmountDisplay(facts);
  if (display.kind === "CONFIRMED") {
    return {
      kind: display.kind, text: display.applied, discounted: display.base !== null,
      title: display.base ? `적용 ${display.applied} · 기본 ${display.base}` : display.applied,
    };
  }
  const text = display.kind === "SET_CHECK" ? LIST_AMOUNT_SHORT_TERMS.SET_CHECK
    : display.kind === "UNDECIDED" ? LIST_AMOUNT_SHORT_TERMS.UNDECIDED
    : display.kind === "REVIEW" ? HANDOFF_LIST_PRICE_REVIEW_NOTE
    : display.text;
  return { kind: display.kind, text, title: display.kind === "MISSING" ? "금액 정보 없음" : display.text, discounted: false };
}

/**
 * Receipt-level payment facts derived from the payment ledger (never per item). 흐름 8차 PR B: `receivable`
 * is the server's own receivableDisplay result for the receipt ('미수 N원 / 받음 완료 / 금액 미정 / 참고 …'); optional
 * for older responses, which keep their earlier lines.
 */
export type ListIntakePayment = Readonly<
  | { status: "OK"; state: PaymentReadState; netRecordedWon: string; referenceBalanceWon: string | null; receivable?: ReceivableDisplay }
  | { status: "UNAVAILABLE" }
>;

/**
 * Display-only fields a list read may add. Optional for older responses; never copied
 * into a selection snapshot or a write request body.
 */
/**
 * 결정 37 (보고서 완성 8, R92): the store color of the item's current 번호택 (its latest NUMBER_TAG record in the
 * PRIMARY slot, still attached). `code` is one of the store's ten colors and `name` is that color's word, so the
 * list never shows color alone. Absent when the item has no attached 번호택, the color is not a store color, or the
 * server or database cannot tell it: no default color is shown then.
 */
export type ListPhysicalTagColor = { code: string; name: string };

export type ListDisplayFacts = {
  priceFacts?: ListItemPriceFacts;
  intakePayment?: ListIntakePayment;
  physicalTagColor?: ListPhysicalTagColor | null;
};

export const LIST_PAYMENT_UNAVAILABLE_TERM = "결제 정보 확인 필요";
export const LIST_LEDGER_REVIEW_TERM = "원장 확인 필요";

/**
 * D12: shown only when the receipt-number column is expanded. Paid total and 미수 come from the
 * ledger summary, and nothing is estimated. 흐름 8차 PR B: a receipt with no payment record shows the
 * server's receivable word ('미수 N원', an old record's '참고 · 이전 기록 …', '금액 미정', …); an older response without
 * it keeps '원장 미기록'.
 */
export function listIntakePaymentLines(payment: ListIntakePayment | undefined): string[] {
  if (!payment) return [];
  if (payment.status === "UNAVAILABLE") return [LIST_PAYMENT_UNAVAILABLE_TERM];
  if (payment.state === "UNRECORDED") return [payment.receivable?.text ?? UNRECORDED_LEDGER_TERM];
  const paid = `수납 ${formatPaymentWon(payment.netRecordedWon)}`;
  if (payment.state === "PRICE_REVIEW") return [paid, PRICE_REVIEW_TERM];
  if (payment.state === "LEDGER_REVIEW" || payment.state === "CANCELLED_REVIEW") return [paid, LIST_LEDGER_REVIEW_TERM];
  if (payment.state === "OVERPAID") return [paid, "초과 기록 확인"];
  return [paid, `미수 ${formatPaymentWon(payment.referenceBalanceWon ?? "0")}`];
}

/**
 * C19 (11-21): the short form of PRICE_REVIEW_TERM ('가격 확인 필요') for the 출고 list's 10px, one-line second line,
 * as the spec words it. The receipt and amount columns keep the full term.
 */
export const HANDOFF_LIST_PRICE_REVIEW_NOTE = "가격 확인";

/**
 * C19 (11-21, G-V2C): a short receipt-level note for the 출고 list's existing second line, from the ledger summary
 * the list read already carries (no new read). '미수 N원' only for a verified positive reference balance (OUTSTANDING);
 * '가격 확인' when the price is not settled (PRICE_REVIEW). An unrecorded ledger, an unreadable summary and the
 * settled, no-charge, overpaid and review states add nothing here (the receipt column keeps their full lines), so an
 * unrecorded receipt never reads as owed, nothing reads as 0원, and 금액 미정 stays the amount column's own word.
 * The balance is the receipt's, so items of one receipt repeat the same value.
 * 흐름 8차 PR B: money not received is 미수, so a receipt with no payment record whose server receivable
 * word is '미수 N원' (a decided price, the default old label) shows it too. Without that word (an older response, an
 * old record's '참고', 금액 미정, …) such a receipt still adds nothing here.
 */
export function listHandoffPaymentNote(payment: ListIntakePayment | undefined): string | null {
  if (!payment || payment.status !== "OK") return null;
  if (payment.state === "PRICE_REVIEW") return HANDOFF_LIST_PRICE_REVIEW_NOTE;
  if (payment.state === "UNRECORDED") {
    const receivable = payment.receivable;
    return receivable?.kind === "OUTSTANDING" && receivable.outstandingWon !== null && /^[1-9]\d*$/.test(receivable.outstandingWon)
      ? `미수 ${formatPaymentWon(receivable.outstandingWon)}` : null;
  }
  if (payment.state !== "OUTSTANDING" || payment.referenceBalanceWon === null) return null;
  return /^[1-9]\d*$/.test(payment.referenceBalanceWon) ? `미수 ${formatPaymentWon(payment.referenceBalanceWon)}` : null;
}

/**
 * D3 / 7-1 A: the name cell shows the phone's last four digits only when another customer with the
 * same name is on the same date. Grouping is unchanged; this only reads the rows already grouped.
 */
export function hasSameNameOtherCustomer<T extends { itemId: string; customerName: string }>(
  dateItems: readonly T[],
  customerItems: readonly T[],
  customerName: string,
): boolean {
  const name = normalizeCustomerIdentityName(customerName);
  if (!name) return false;
  const own = new Set(customerItems.map((item) => item.itemId));
  return dateItems.some((item) => !own.has(item.itemId) && normalizeCustomerIdentityName(item.customerName) === name);
}

export function listPhoneTail(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : "연락처 없음";
}

/**
 * 흐름-29: '뒤 1234' for the 진행 중인 접수 strip, from the phone the intake already holds (no read).
 * Nothing when fewer than four digits are known, so a missing number never reads as a value.
 */
export function phoneTailLabel(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `뒤 ${digits.slice(-4)}` : null;
}
