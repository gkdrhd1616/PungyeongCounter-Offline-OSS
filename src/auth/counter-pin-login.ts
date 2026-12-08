// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import {
  createCounterSession,
  counterSessionCookie,
} from "@/auth/counter-session";
import { verifyCounterPin } from "@/auth/counter-pin";
import {
  clearCounterLoginFailures,
  counterLoginAllowed,
  counterLoginKey,
  recordCounterLoginFailure,
} from "@/auth/login-rate-limit";

const loginSchema = z.object({ pin: z.string().regex(/^\d{4,12}$/) }).strict();

export type CounterPinCredentials = Readonly<{ pinHash: string | undefined; sessionSecret: string | undefined }>;

/** Verifies only a configured staff PIN, independently of the application's development login bypass. */
export async function authenticateCounterPin(
  request: Request,
  { pinHash, sessionSecret }: CounterPinCredentials,
  { writeCookie = counterSessionCookie, rateLimitKey }: {
    writeCookie?: typeof counterSessionCookie;
    rateLimitKey?: string;
  } = {},
): Promise<Response> {
  if (!pinHash
    || pinHash.includes("replace-with")
    || !sessionSecret
    || sessionSecret.startsWith("replace-")) {
    return Response.json(
      { error: { code: "AUTH_NOT_CONFIGURED", message: "서버 관리자에게 카운터 로그인을 설정해 달라고 요청해 주세요." } },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  const loginKey = rateLimitKey ?? counterLoginKey(request);
  const limit = counterLoginAllowed(loginKey);
  if (!limit.allowed) {
    return Response.json(
      { error: { code: "LOGIN_RATE_LIMITED", message: "로그인 시도가 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요." } },
      {
        status: 429,
        headers: { "Cache-Control": "no-store", "Retry-After": String(limit.retryAfterSeconds) },
      },
    );
  }
  let parsed: z.infer<typeof loginSchema>;
  try {
    parsed = loginSchema.parse(await request.json());
  } catch {
    recordCounterLoginFailure(loginKey);
    return Response.json(
      { error: { code: "INVALID_PIN", message: "카운터 PIN을 확인해 주세요." } },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!await verifyCounterPin(parsed.pin, pinHash)) {
    recordCounterLoginFailure(loginKey);
    await new Promise((resolve) => setTimeout(resolve, 450));
    return Response.json(
      { error: { code: "INVALID_PIN", message: "카운터 PIN을 확인해 주세요." } },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  clearCounterLoginFailures(loginKey);
  const response = Response.json(
    { authenticated: true },
    { headers: { "Cache-Control": "no-store" } },
  );
  response.headers.append(
    "Set-Cookie",
    writeCookie(await createCounterSession(Date.now(), sessionSecret), request),
  );
  return response;
}
