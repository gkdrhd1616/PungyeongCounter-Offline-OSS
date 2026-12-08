// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z, ZodError } from "zod";
import { paymentPostingRequestSchema } from "@/domain/payment-posting-contracts";
import { IntakeServiceError } from "@/server/errors";
import type { PaymentPostingCore } from "@/server/payment-posting-core";
import { safeErrorMetadata } from "@/server/safe-error-log";

type Dependencies = { service: Pick<PaymentPostingCore, "getContext" | "post">; storeId: string };
function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
}
export function paymentPostingErrorResponse(error: unknown): Response {
  if (error instanceof IntakeServiceError) {
    // 세탁물 시트 2단계: a garment refusal also names the garments it is about (ids only, no names or amounts).
    const itemIds = error.code.startsWith("GARMENT_") && Array.isArray(error.details?.itemIds) ? error.details.itemIds : null;
    return json({ error: { code: error.code, message: error.message, ...(itemIds ? { itemIds } : {}) } }, error.status);
  }
  if (error instanceof ZodError) return json({ error: { code: "INVALID_INPUT", message: "수납 입력값을 확인해 주세요." } }, 400);
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  if (code === "P0221" || code === "P0222") return json({ error: { code: "PAYMENT_PRICE_STALE", message: "가격이나 품목이 바뀌었습니다. 최신 내용을 확인해 주세요." } }, 409);
  if (code === "P0223") return json({ error: { code: "PAYMENT_AMOUNT_EXCEEDS_BALANCE", message: "접수 금액을 초과해 기록할 수 없습니다." } }, 409);
  if (code === "P0224") return json({ error: { code: "PAYMENT_NOT_ELIGIBLE", message: "접수의 확정 가격을 확인해 주세요." } }, 409);
  if (code === "P0451") return json({ error: { code: "PAYMENT_CONFIRMED_CHARGE_STALE", message: "확정 금액·수납 내역이 달라졌거나 기록 범위를 확인해야 합니다. 최신 내용을 확인해 주세요." } }, 409);
  console.error("payment posting error", safeErrorMetadata(error));
  return json({ error: { code: "PAYMENT_RESULT_UNCERTAIN", message: "결과를 확인하지 못했습니다. 입력을 유지한 채 같은 요청으로 다시 확인해 주세요." } }, 500);
}
/**
 * 사업주 정정: the staff posting route names the two payment-execution refusals instead of
 * the generic 'result uncertain' 500. Both come from guard_payment_execution_open_claim, a BEFORE INSERT row trigger
 * inside the posting transaction, and post() answers an already-recorded operation key by its exact replay read before
 * any insert, so a P0522/P0535 means nothing of this request was saved. The other routes that share
 * paymentPostingErrorResponse (posting context) keep their answers unchanged.
 */
const PAYMENT_OPERATION_REFUSALS: Readonly<Record<string, { code: string; message: string }>> = Object.freeze({
  P0522: { code: "PAYMENT_EXECUTION_CLAIM_ACTIVE", message: "이 접수에 아직 끝나지 않은 단말 결제가 있어 저장하지 않았습니다. 단말 결제를 먼저 마친 뒤 다시 확인해 주세요." },
  P0535: { code: "PAYMENT_EXECUTION_CONTRADICTION_UNRESOLVED", message: "이 접수의 단말 결제 결과가 기록과 맞지 않아 대사가 필요합니다. 저장하지 않았습니다. 대사를 마친 뒤 다시 확인해 주세요." },
});
export function paymentOperationErrorResponse(error: unknown): Response {
  const code = !(error instanceof IntakeServiceError) && typeof error === "object" && error !== null && "code" in error ? String(error.code) : null;
  const refusal = code !== null && Object.hasOwn(PAYMENT_OPERATION_REFUSALS, code) ? PAYMENT_OPERATION_REFUSALS[code] : null;
  return refusal ? json({ error: { code: refusal.code, message: refusal.message } }, 409) : paymentPostingErrorResponse(error);
}
function noQuery(request: Request): void {
  if (new URL(request.url).search) throw new IntakeServiceError("INVALID_INPUT", "결제 입력값은 요청 본문으로 보내 주세요.", 400);
}
export async function getPaymentPostingContextHttp(request: Request, intakeId: string, dependencies: Dependencies): Promise<Response> {
  try {
    noQuery(request);
    return json(await dependencies.service.getContext(dependencies.storeId, z.uuid().parse(intakeId)));
  } catch (error) { return paymentPostingErrorResponse(error); }
}
async function boundedJson(request: Request, maxLength: number): Promise<unknown> {
  noQuery(request);
  // Bound private JSON before parsing. No request bodies, names or SQL go to logs.
  const body = await request.text();
  if (body.length > maxLength) throw new IntakeServiceError("INVALID_INPUT", "한 번에 입력할 수 있는 범위를 초과했습니다.", 400);
  try { return JSON.parse(body); } catch { throw new IntakeServiceError("INVALID_JSON", "JSON 요청 본문이 올바르지 않습니다.", 400); }
}
/** Records a local cash entry without contacting an external service. */
export async function postPaymentOperationHttp(request: Request, dependencies: Dependencies): Promise<Response> {
  try {
    const parsed = await boundedJson(request, 100_000);
    const result = await dependencies.service.post(dependencies.storeId, paymentPostingRequestSchema.parse(parsed));
    return json(result, result.replayed ? 200 : 201);
  } catch (error) { return paymentOperationErrorResponse(error); }
}
