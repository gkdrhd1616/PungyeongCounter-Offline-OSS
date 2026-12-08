// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z, ZodError } from "zod";

import { paymentLedgerSearchSchema } from "@/domain/payment-contracts";
import { isPagedPaymentListSearch } from "@/domain/payment-list-page";
import { IntakeServiceError } from "@/server/errors";
import type { PaymentLedgerReader } from "@/server/payment-ledger-reader";
import { safeErrorMetadata } from "@/server/safe-error-log";

export type PaymentHttpDependencies = { service: PaymentLedgerReader; storeId: string };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
}

export function paymentErrorResponse(error: unknown): Response {
  if (error instanceof IntakeServiceError) {
    return json({ error: { code: error.code, message: error.message } }, error.status);
  }
  if (error instanceof ZodError) {
    // Do not serialize values, unknown property names, SQL, or PII in errors.
    return json({ error: { code: "INVALID_INPUT", message: "입력값을 확인해 주세요." } }, 400);
  }
  console.error("payment ledger read error", safeErrorMetadata(error));
  return json({ error: { code: "INTERNAL_ERROR", message: "결제 원장을 조회하지 못했습니다." } }, 500);
}

function requirePrivateSearchBody(request: Request): void {
  if (new URL(request.url).search) {
    throw new IntakeServiceError("SEARCH_BODY_REQUIRED", "검색 조건은 요청 본문으로 보내 주세요.", 400);
  }
}

export async function listPaymentLedgerHttp(request: Request, dependencies: PaymentHttpDependencies): Promise<Response> {
  try {
    requirePrivateSearchBody(request);
    return json(await dependencies.service.list(dependencies.storeId, { query: "", view: "ATTENTION" }));
  } catch (error) { return paymentErrorResponse(error); }
}

export async function getPaymentAttentionSummaryHttp(request: Request, dependencies: PaymentHttpDependencies): Promise<Response> {
  try {
    requirePrivateSearchBody(request);
    return json(await dependencies.service.getAttentionSummary(dependencies.storeId));
  } catch (error) { return paymentErrorResponse(error); }
}

/** 결정 3 '오늘 받은 돈'. No query: the day and the store are the server's, never the caller's. */
export async function getTodayReceivedHttp(
  request: Request, dependencies: PaymentHttpDependencies, now: () => Date = () => new Date(),
): Promise<Response> {
  try {
    requirePrivateSearchBody(request);
    return json(await dependencies.service.getTodayReceived(dependencies.storeId, now()));
  } catch (error) { return paymentErrorResponse(error); }
}

/**
 * '돈·연동' 점단가·객단가. GET with exactly `days=7` or `days=30` and no body: the
 * store and today are the server's, never the caller's.
 */
export async function getTodayUnitPricesHttp(
  request: Request, dependencies: PaymentHttpDependencies, now: () => Date = () => new Date(),
): Promise<Response> {
  try {
    const query = new URL(request.url).searchParams;
    const days = query.get("days");
    if (request.body !== null || query.size !== 1 || (days !== "7" && days !== "30")) {
      throw new IntakeServiceError("INVALID_INPUT", "기간은 7일 또는 30일만 고를 수 있습니다.", 400);
    }
    return json(await dependencies.service.getTodayUnitPrices(dependencies.storeId, now(), days === "7" ? 7 : 30));
  } catch (error) { return paymentErrorResponse(error); }
}

/**
 * 매출 분석: GET only,?period=TODAY|WEEK|MONTH|LAST_7_DAYS or?period=CUSTOM&from=YYYY-MM-DD&to=YYYY-MM-DD. The store is
 * the server runtime's; no other parameter is taken.
 */
export async function getStoreSalesAnalysisHttp(
  request: Request, dependencies: PaymentHttpDependencies, now: () => Date = () => new Date(),
): Promise<Response> {
  try {
    const query = new URL(request.url).searchParams;
    const period = query.get("period");
    const fixed = period === "TODAY" || period === "WEEK" || period === "MONTH" || period === "LAST_7_DAYS";
    const custom = period === "CUSTOM" && query.size === 3 && query.has("from") && query.has("to");
    if (request.body !== null || !(custom || (fixed && query.size === 1))) {
      throw new IntakeServiceError("INVALID_INPUT", "기간은 오늘·이번 주·이번 달 또는 직접 고른 날짜만 지정할 수 있습니다.", 400);
    }
    return json(await dependencies.service.getStoreSalesAnalysis(dependencies.storeId, now(),
      custom ? { period: "CUSTOM", from: query.get("from") ?? "", to: query.get("to") ?? "" }
        : { period: period as "TODAY" | "WEEK" | "MONTH" | "LAST_7_DAYS" }));
  } catch (error) { return paymentErrorResponse(error); }
}

export async function getDayCloseHttp(
  request: Request, dependencies: PaymentHttpDependencies, now: () => Date = () => new Date(),
): Promise<Response> {
  try {
    const query = new URL(request.url).searchParams;
    if (request.body !== null || query.size > 1 || (query.size === 1 && !query.has("date") && !query.has("weekEnding"))) {
      throw new IntakeServiceError("INVALID_INPUT", "일 마감은 날짜만 지정할 수 있습니다.", 400);
    }
    // '최근 7일': its own light read, asked only from the day-close window's button.
    const weekEnding = query.get("weekEnding");
    if (weekEnding !== null) return json(await dependencies.service.getDayCloseWeek(dependencies.storeId, weekEnding));
    return json(await dependencies.service.getDayClose(dependencies.storeId, now(), query.get("date") ?? undefined));
  } catch (error) { return paymentErrorResponse(error); }
}

export async function searchPaymentLedgerHttp(request: Request, dependencies: PaymentHttpDependencies): Promise<Response> {
  try {
    requirePrivateSearchBody(request);
    let body: unknown;
    try { body = await request.json(); } catch {
      throw new IntakeServiceError("INVALID_JSON", "JSON 요청 본문이 올바르지 않습니다.", 400);
    }
    const input = paymentLedgerSearchSchema.parse(body);
    // item 1 (D7): the whole-store 전체 접수 / 결제 내역 list is read in 100-row server pages with a
    // whole-condition summary; the attention queue and one customer's list stay complete.
    return json(isPagedPaymentListSearch(input)
      ? await dependencies.service.listPage(dependencies.storeId, input)
      : await dependencies.service.list(dependencies.storeId, input));
  } catch (error) { return paymentErrorResponse(error); }
}

export async function getPaymentLedgerHttp(intakeId: string, dependencies: PaymentHttpDependencies): Promise<Response> {
  try {
    const id = z.uuid().parse(intakeId);
    return json(await dependencies.service.getDetail(dependencies.storeId, id));
  } catch (error) { return paymentErrorResponse(error); }
}
