// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z, ZodError } from "zod";
import { processPriceCorrectionPreviewRequestSchema, processPriceCorrectionRequestSchema } from "@/domain/process-price-correction-contracts";
import { FIXED_COUPON_PRICE_LOCKED_MESSAGE } from "@/domain/checkout-coupon-choices";
import { IntakeServiceError } from "@/server/errors";
import type { ProcessPriceCorrectionService } from "@/server/process-price-correction-service";
import { safeErrorMetadata } from "@/server/safe-error-log";

export type ProcessPriceCorrectionHttpDependencies = { service: ProcessPriceCorrectionService; storeId: string };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
// Only these known preconditions/rolled-back database guards can say NOT_APPLIED.
// Never forward an arbitrary SQL or service message, including on a 4xx error.
const knownErrors: Record<string, { status: number; message: string }> = {
  INVALID_INPUT: { status: 400, message: "정정할 공정·금액·사유와 확인 정보를 점검해 주세요." },
  INVALID_JSON: { status: 400, message: "JSON 요청 본문이 올바르지 않습니다." },
  REQUEST_TOO_LARGE: { status: 413, message: "가격정정 요청이 너무 큽니다." },
  METHOD_NOT_ALLOWED: { status: 405, message: "지원하지 않는 요청 방식입니다." },
  STORE_NOT_FOUND: { status: 404, message: "매장을 찾을 수 없습니다." },
  PROCESS_PRICE_ITEM_NOT_FOUND: { status: 404, message: "선택한 접수의 품목을 찾을 수 없습니다." },
  PROCESS_PRICE_NOT_ALLOWED: { status: 409, message: "확정된 접수의 취소되지 않은 공정 원장만 정정할 수 있습니다." },
  PROCESS_PRICE_INVALID_CHANGE: { status: 400, message: "선택한 공정에 달라지는 금액을 0원 이상으로 입력해 주세요." },
  PROCESS_PRICE_STALE: { status: 409, message: "접수·품목·가격·수납 정보가 바뀌었습니다. 최신 내용을 확인해 주세요." },
  PROCESS_PRICE_QUOTE_STALE: { status: 409, message: "미리보기 이후 가격정정 근거가 바뀌었습니다. 다시 확인해 주세요." },
  PROCESS_PRICE_LIMIT: { status: 400, message: "정정할 접수 정보가 지원 범위를 벗어납니다." },
  PROCESS_PRICE_CONFLICT: { status: 409, message: "가격정정 검증 중 변경을 확인해 저장하지 않았습니다. 최신 내용을 확인해 주세요." },
  // Migration 055 refused a price change that would drop a fixed coupon share (P0541); nothing was applied.
  FIXED_COUPON_PRICE_LOCKED: { status: 409, message: FIXED_COUPON_PRICE_LOCKED_MESSAGE },
  IDEMPOTENCY_KEY_REUSED: { status: 409, message: "같은 요청 번호를 다른 가격정정에 사용할 수 없습니다. 기존 요청을 보존해 주세요." },
};
export function processPriceCorrectionErrorResponse(error: unknown): Response {
  const code = error instanceof ZodError ? "INVALID_INPUT" : error instanceof IntakeServiceError ? error.code : null;
  const known = code === null ? undefined : knownErrors[code];
  if (code && known && (error instanceof ZodError || (error instanceof IntakeServiceError && error.status === known.status))) {
    return json({ error: { code, message: known.message,
      ...(code === "IDEMPOTENCY_KEY_REUSED" ? {} : { disposition: "NOT_APPLIED" }),
    } }, known.status);
  }
  console.error("process price correction API error", safeErrorMetadata(error));
  return json({ error: { code: "INTERNAL_ERROR", message: "가격정정 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해 주세요." } }, 500);
}
function assertRequest(request: Request, method: string): void {
  if (request.method !== method) throw new IntakeServiceError("METHOD_NOT_ALLOWED", "", 405);
  if (new URL(request.url).searchParams.size) throw new IntakeServiceError("INVALID_INPUT", "", 400);
}
async function body(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new IntakeServiceError("INVALID_JSON", "", 400);
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 16_384) { await reader.cancel(); throw new IntakeServiceError("REQUEST_TOO_LARGE", "", 413); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new IntakeServiceError("INVALID_JSON", "", 400); }
}
export async function getProcessPriceCorrectionContextHttp(request: Request, intakeId: string, itemId: string,
  dependencies: ProcessPriceCorrectionHttpDependencies): Promise<Response> {
  try {
    assertRequest(request, "GET");
    return json(await dependencies.service.getContext(dependencies.storeId, z.uuid().parse(intakeId), z.uuid().parse(itemId)));
  } catch (error) { return processPriceCorrectionErrorResponse(error); }
}
export async function previewProcessPriceCorrectionHttp(request: Request, intakeId: string, itemId: string,
  dependencies: ProcessPriceCorrectionHttpDependencies): Promise<Response> {
  try {
    assertRequest(request, "POST");
    const id = z.uuid().parse(intakeId); const selectedItemId = z.uuid().parse(itemId);
    const input = processPriceCorrectionPreviewRequestSchema.parse(await body(request));
    return json(await dependencies.service.preview(dependencies.storeId, id, selectedItemId, input));
  } catch (error) { return processPriceCorrectionErrorResponse(error); }
}
export async function saveProcessPriceCorrectionHttp(request: Request, intakeId: string, itemId: string,
  dependencies: ProcessPriceCorrectionHttpDependencies): Promise<Response> {
  try {
    assertRequest(request, "POST");
    const id = z.uuid().parse(intakeId); const selectedItemId = z.uuid().parse(itemId);
    const input = processPriceCorrectionRequestSchema.parse(await body(request));
    return json(await dependencies.service.save(dependencies.storeId, id, selectedItemId, input));
  } catch (error) { return processPriceCorrectionErrorResponse(error); }
}
