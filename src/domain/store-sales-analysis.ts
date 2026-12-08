// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

import { dayCloseDateSchema } from "@/domain/day-close-contracts";
import type { PaymentIntakeSummary } from "@/domain/payment-contracts";
import { receivableDisplay, type ReceivableSummary } from "@/domain/receivable-display";
import { daysEndingOn, unitPriceWon } from "@/domain/today-unit-price-contracts";

/**
 * a store's own 매출 분석. ONE definition, read by the '오늘' card, its detail window and (later)
 * the HQ summary of, so the numbers never differ between screens. Counter-native records only
 * (laundry_intakes and COUNTER_NATIVE ledger headers); EasyHara history (MIRROR/PROJECTION tables) is not counted.
 *
 * Per store calendar day (stores.timezone, local midnight to local midnight):
 * - 매출 (salesWon): the current total_won of the day's accepted intakes (the day close's rule: confirmed, not cancelled,
 *   by created_at) whose prices are all decided (pricing_complete, and no 시작가 '…원부터' item). An explicit 0원 intake
 *   adds 0. An intake with an undecided or starting price is never summed: it is counted in undecidedIntakeCount /
 *   undecidedItemCount instead.
 * - 세탁물 개수 (itemCount): the noncancelled items of all the day's accepted intakes; salesItemCount is the part of
 *   them in the summed (decided) intakes.
 * - 점단가 = salesWon ÷ salesItemCount (both on the decided intakes only), rounded half up; none when there is no item.
 * - 받은 금액 (receivedWon) and its tenders: the day's PAYMENT headers by occurred_at, per tender method (현금·카드·계좌이체;
 *   the ledger has no separate 모바일 method). 환불·취소 are the REFUND / CANCELLATION headers, shown apart, never netted.
 * A later price correction changes an earlier day's 매출 (it is read as the intakes stand now). Read only.
 */

export const SALES_ANALYSIS_MAX_DAYS = 92;
export const SALES_ANALYSIS_TOP_ITEMS = 10;
/** LAST_7_DAYS is the card's own trend read (today and the six days before); the window offers the other four. */
export const SALES_PERIOD_KINDS = ["TODAY", "WEEK", "MONTH", "LAST_7_DAYS", "CUSTOM"] as const;
export type SalesPeriodKind = (typeof SALES_PERIOD_KINDS)[number];

/** The words shown in the card's and window's 설명창: the same sentences as the definition above. */
export const SALES_ANALYSIS_DEFINITIONS = Object.freeze({
  sales: "매출: 그 날 받은 접수(확정·미취소, 접수 시각 기준) 가운데 가격이 다 정해진 접수의 금액 합계입니다. 0원 접수는 0으로 더하고, 금액 미정이나 시작가('…원부터') 품목이 있는 접수는 더하지 않고 따로 셉니다. 나중에 가격을 정정하면 지난 날짜 숫자도 바뀝니다.",
  items: "세탁물 개수: 그 날 받은 접수의 취소되지 않은 품목 수입니다.",
  unitPrice: "점단가(접수 기준): 매출 ÷ 가격이 다 정해진 접수의 세탁물 개수입니다. 금액 미정·시작가 접수는 분자·분모 모두에서 뺍니다.",
  received: "받은 금액: 그 날 기록한 '받음' 합계(기록 시각 기준)입니다. 수단은 현금·카드·계좌이체입니다. 환불·취소는 따로 보여 주고 빼지 않습니다.",
  receivables: "미수: '결제 기록 확인'과 같은 계산의 지금 미수 합계입니다. 기간과 관계없이 지금 남은 돈입니다.",
  scope: "이 매장 Counter 기록만 셉니다. EasyHara 이전 기록은 넣지 않습니다.",
});

const wonSchema = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
const count = z.number().int().nonnegative();

export const salesAnalysisDaySchema = z.strictObject({
  businessDate: dayCloseDateSchema,
  salesWon: wonSchema,
  salesIntakeCount: count,
  salesItemCount: count,
  undecidedIntakeCount: count,
  undecidedItemCount: count,
  intakeCount: count,
  itemCount: count,
  receivedWon: wonSchema,
  cashWon: wonSchema,
  cardWon: wonSchema,
  transferWon: wonSchema,
  refundWon: wonSchema,
  cancellationWon: wonSchema,
});
export type SalesAnalysisDay = z.infer<typeof salesAnalysisDaySchema>;

/** Per item name over the period: all noncancelled items, and the decided prices of those whose price is decided. */
export const salesAnalysisItemSchema = z.strictObject({
  itemName: z.string().min(1).max(200),
  itemCount: z.number().int().positive(),
  pricedWon: wonSchema,
  undecidedCount: count,
});
export type SalesAnalysisItem = z.infer<typeof salesAnalysisItemSchema>;

export const salesAnalysisResponseSchema = z.strictObject({
  scope: z.literal("COUNTER_NATIVE"),
  readOnly: z.literal(true),
  period: z.enum(SALES_PERIOD_KINDS),
  from: dayCloseDateSchema,
  to: dayCloseDateSchema,
  /** The store's calendar date at the read. */
  today: dayCloseDateSchema,
  timeZone: z.string().min(1).max(64),
  readAt: z.iso.datetime(),
  days: z.array(salesAnalysisDaySchema).min(1).max(SALES_ANALYSIS_MAX_DAYS),
  /** The same number of days right before `from`, for 앞 기간 대비. */
  previousDays: z.array(salesAnalysisDaySchema).min(1).max(SALES_ANALYSIS_MAX_DAYS),
  topItems: z.array(salesAnalysisItemSchema).max(SALES_ANALYSIS_TOP_ITEMS),
}).refine((report) => report.days.length === report.previousDays.length
  && report.days.every((day, index) => day.businessDate === salesDays(report.from, report.to)[index])
  && report.previousDays.every((day, index) => day.businessDate === salesDays(previousSalesPeriod(report).from, previousSalesPeriod(report).to)[index]));
export type SalesAnalysisResponse = z.infer<typeof salesAnalysisResponseSchema>;

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00.000Z`) / DAY_MS;
const dateOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** from..to inclusive, oldest first (empty when to is before from). */
export function salesDays(from: string, to: string): string[] {
  const length = dayNumber(to) - dayNumber(from) + 1;
  return length > 0 ? daysEndingOn(to, length) : [];
}

/** The period for a kind on the store's `today`: 오늘, 이번 주 (Monday to today), 이번 달 (the 1st to today), 최근 7일. */
export function salesPeriod(kind: Exclude<SalesPeriodKind, "CUSTOM">, today: string): { from: string; to: string } {
  if (kind === "TODAY") return { from: today, to: today };
  if (kind === "LAST_7_DAYS") return { from: dateOf(dayNumber(today) - 6), to: today };
  if (kind === "MONTH") return { from: `${today.slice(0, 8)}01`, to: today };
  const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay(); // 0 Sunday
  return { from: dateOf(dayNumber(today) - ((weekday + 6) % 7)), to: today };
}

/** The same number of days ending the day before `from`. */
export function previousSalesPeriod(period: { from: string; to: string }): { from: string; to: string } {
  const length = dayNumber(period.to) - dayNumber(period.from) + 1;
  return { from: dateOf(dayNumber(period.from) - length), to: dateOf(dayNumber(period.from) - 1) };
}

/** A chosen range: valid dates, from <= to <= today, at most SALES_ANALYSIS_MAX_DAYS days. Null when it is not. */
export function customSalesPeriod(from: string, to: string, today: string): { from: string; to: string } | null {
  if (!dayCloseDateSchema.safeParse(from).success || !dayCloseDateSchema.safeParse(to).success) return null;
  const length = dayNumber(to) - dayNumber(from) + 1;
  if (!Number.isInteger(length) || length < 1 || length > SALES_ANALYSIS_MAX_DAYS || dayNumber(to) > dayNumber(today)) return null;
  return { from, to };
}

const add = (left: string, right: string) => (BigInt(left) + BigInt(right)).toString();

/** The days added up, with the 점단가 of the sum (never an average of daily unit prices). */
export function salesTotals(days: readonly SalesAnalysisDay[]) {
  const total = days.reduce((sum, day) => ({
    salesWon: add(sum.salesWon, day.salesWon),
    salesIntakeCount: sum.salesIntakeCount + day.salesIntakeCount,
    salesItemCount: sum.salesItemCount + day.salesItemCount,
    undecidedIntakeCount: sum.undecidedIntakeCount + day.undecidedIntakeCount,
    undecidedItemCount: sum.undecidedItemCount + day.undecidedItemCount,
    intakeCount: sum.intakeCount + day.intakeCount,
    itemCount: sum.itemCount + day.itemCount,
    receivedWon: add(sum.receivedWon, day.receivedWon),
    cashWon: add(sum.cashWon, day.cashWon),
    cardWon: add(sum.cardWon, day.cardWon),
    transferWon: add(sum.transferWon, day.transferWon),
    refundWon: add(sum.refundWon, day.refundWon),
    cancellationWon: add(sum.cancellationWon, day.cancellationWon),
  }), {
    salesWon: "0", salesIntakeCount: 0, salesItemCount: 0, undecidedIntakeCount: 0, undecidedItemCount: 0,
    intakeCount: 0, itemCount: 0, receivedWon: "0", cashWon: "0", cardWon: "0", transferWon: "0", refundWon: "0", cancellationWon: "0",
  });
  return { ...total, unitPriceWon: salesUnitPriceWon(total) };
}

/** 점단가 of one day or a sum: 매출 ÷ the decided intakes' items, null when there is none. */
export function salesUnitPriceWon(day: Pick<SalesAnalysisDay, "salesWon" | "salesItemCount">): string | null {
  return unitPriceWon(day.salesWon, day.salesItemCount);
}

/** 앞 기간 대비: the difference and the change in percent (one decimal, half up), null percent when the previous is 0. */
export function salesChange(current: string, previous: string): { differenceWon: string; percent: string | null } {
  const now = BigInt(current), before = BigInt(previous);
  const differenceWon = (now - before).toString();
  if (before === BigInt(0)) return { differenceWon, percent: null };
  const scaled = (now - before) * BigInt(2000); // tenths of a percent, doubled for half-up rounding
  const sign = scaled < BigInt(0) ? -1 : 1;
  const magnitude = (sign < 0 ? -scaled : scaled) / before;
  const tenths = (magnitude + BigInt(1)) / BigInt(2);
  return { differenceWon, percent: `${sign < 0 && tenths !== BigInt(0) ? "-" : ""}${tenths / BigInt(10)}.${tenths % BigInt(10)}` };
}

/** 미수 리스트 row: one customer's intakes that the shared receivable display reads as '미수 N원'. */
export type ReceivableCustomerRow = Readonly<{
  customerId: string; customerName: string; oldestDate: string; ageDays: number; outstandingWon: string; intakeCount: number;
}>;
export type ReceivableCustomerOrder = "OLDEST" | "AMOUNT";

const localDate = (iso: string, timeZone: string) => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
};

/**
 * 미수 리스트: the '결제 기록 확인' list (ATTENTION, the population its 미수 합계 adds up) grouped
 * by customer, with each intake's amount taken from receivableDisplay exactly as that 미수 합계 takes it. Only '미수 N원'
 * intakes count; 금액 미정, 확인 필요 and 참고 rows are left out. 접수일 is the oldest such intake's store date; 경과일 counts
 * from it to `today`. View only.
 */
export function receivableCustomerRows(
  items: readonly (ReceivableSummary & Pick<PaymentIntakeSummary, "customerId" | "customerName" | "createdAt">)[],
  today: string, timeZone: string, order: ReceivableCustomerOrder = "OLDEST",
): ReceivableCustomerRow[] {
  const byCustomer = new Map<string, { customerName: string; oldestDate: string; outstanding: bigint; intakeCount: number }>();
  for (const item of items) {
    const won = receivableDisplay(item).outstandingWon;
    if (won === null) continue;
    const date = localDate(item.createdAt, timeZone);
    const row = byCustomer.get(item.customerId);
    if (!row) byCustomer.set(item.customerId, { customerName: item.customerName, oldestDate: date, outstanding: BigInt(won), intakeCount: 1 });
    else {
      row.outstanding += BigInt(won);
      row.intakeCount += 1;
      if (date < row.oldestDate) row.oldestDate = date;
    }
  }
  const rows = [...byCustomer].map(([customerId, row]) => ({ customerId, customerName: row.customerName, oldestDate: row.oldestDate,
    ageDays: Math.max(0, dayNumber(today) - dayNumber(row.oldestDate)), outstandingWon: row.outstanding.toString(), intakeCount: row.intakeCount }));
  const larger = (left: ReceivableCustomerRow, right: ReceivableCustomerRow) => {
    const difference = BigInt(right.outstandingWon) - BigInt(left.outstandingWon);
    return difference > BigInt(0) ? 1 : difference < BigInt(0) ? -1 : 0;
  };
  const older = (left: ReceivableCustomerRow, right: ReceivableCustomerRow) => left.oldestDate.localeCompare(right.oldestDate);
  return rows.sort((left, right) => (order === "AMOUNT" ? larger(left, right) || older(left, right) : older(left, right) || larger(left, right))
    || left.customerId.localeCompare(right.customerId));
}
