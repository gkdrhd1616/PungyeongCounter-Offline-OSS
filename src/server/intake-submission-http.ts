// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";
import { z, ZodError } from "zod";
import { intakeSubmissionHashSource, intakeSubmissionRequestSchema, intakeTagOverlapsSchema } from "@/domain/intake-submission-contracts";
import { IntakeSubmissionError, type IntakeSubmissionCore } from "@/server/intake-submission-core";
import { IntakeServiceError } from "@/server/errors";
import { safeErrorMetadata } from "@/server/safe-error-log";

export type IntakeSubmissionHttpDependencies = { service: Pick<IntakeSubmissionCore, "submit">; storeId: string };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const candidatesSchema = z.array(z.object({ id: z.uuid(), name: z.string(), phoneMasked: z.string(), customerCode: z.string(), lastIntakeDate: z.string().nullable(), currentItemCount: z.number().int().nonnegative() }));

export function intakeSubmissionErrorResponse(error: unknown): Response {
  if (error instanceof IntakeSubmissionError) {
    if (error.originalError !== undefined) console.error("intake submission API error", safeErrorMetadata(error.originalError));
    const candidates = error.code === "CUSTOMER_IDENTITY_REVIEW_REQUIRED" ? candidatesSchema.safeParse(error.details?.candidates) : null;
    const tagOverlaps = error.code === "TAG_RECENT_OVERLAP" ? intakeTagOverlapsSchema.safeParse(error.details?.tagOverlaps) : null;
    return json({ error: { code: error.code, message: error.message, disposition: error.disposition, ...error.binding,
      ...(candidates?.success ? { candidates: candidates.data } : {}),
      ...(tagOverlaps?.success ? { tagOverlaps: tagOverlaps.data } : {}),
    } }, error.status);
  }
  if (error instanceof ZodError) return json({ error: { code: "INVALID_INPUT", message: "보존된 접수 입력을 확인해 주세요. 보낸 저장 요청을 자동으로 버리지 않습니다.", disposition: "RETAIN" } }, 400);
  if (error instanceof IntakeServiceError) return json({ error: { code: error.code, message: error.message, disposition: "RETAIN" } }, error.status);
  console.error("intake submission API error", safeErrorMetadata(error));
  return json({ error: { code: "INTERNAL_ERROR", message: "접수 결과를 확인하지 못했습니다. 같은 저장 요청을 보존해 주세요.", disposition: "RETAIN" } }, 500);
}

export async function readIntakeSubmissionBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new IntakeServiceError("INVALID_JSON", "보존된 JSON 접수 원문이 필요합니다.", 400);
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 1_048_576) {
        await reader.cancel();
        throw new IntakeServiceError("REQUEST_TOO_LARGE", "접수 요청이 너무 큽니다. 보낸 저장 요청을 보존하고 확인해 주세요.", 413);
      }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new IntakeServiceError("INVALID_JSON", "접수 원문의 JSON 형식을 확인해 주세요.", 400); }
}

export async function submitIntakeHttp(request: Request, dependencies: IntakeSubmissionHttpDependencies): Promise<Response> {
  try {
    if (new URL(request.url).searchParams.size > 0) throw new IntakeServiceError("INVALID_INPUT", "접수 정보는 요청 본문으로만 보내 주세요.", 400);
    const input = intakeSubmissionRequestSchema.parse(await readIntakeSubmissionBody(request));
    const headerKey = request.headers.get("Idempotency-Key");
    if (headerKey !== null && headerKey !== input.createKey) {
      throw new IntakeSubmissionError("IDEMPOTENCY_KEY_REUSED", "접수 원문의 요청 번호와 헤더가 다릅니다. 같은 저장 요청을 확인해 주세요.", 409, "RETAIN",
        { createKey: input.createKey, requestSha256: createHash("sha256").update(intakeSubmissionHashSource(input.input)).digest("hex") });
    }
    const result = await dependencies.service.submit(dependencies.storeId, input);
    return json(result, result.resultKind === "CREATED_AND_CONFIRMED" && !result.replayed ? 201 : 200);
  } catch (error) { return intakeSubmissionErrorResponse(error); }
}
