// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";

type Attempt = { failures: number; firstFailureAt: number; blockedUntil: number };
const WINDOW_MS = 15 * 60_000;
const BLOCK_MS = 15 * 60_000;
const MAX_FAILURES = 5;

const loginRuntime = globalThis as typeof globalThis & {
  counterLoginAttempts?: Map<string, Attempt>;
};

function attempts(): Map<string, Attempt> {
  loginRuntime.counterLoginAttempts ??= new Map();
  return loginRuntime.counterLoginAttempts;
}

export function counterLoginKey(request: Request): string {
  const source = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || request.headers.get("x-real-ip")?.trim()
    || "direct-unknown";
  return createHash("sha256").update(source).digest("hex");
}

export function counterLoginAllowed(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
  const current = attempts().get(key);
  if (!current) return { allowed: true, retryAfterSeconds: 0 };
  if (current.blockedUntil > now) {
    return { allowed: false, retryAfterSeconds: Math.ceil((current.blockedUntil - now) / 1000) };
  }
  if (current.firstFailureAt + WINDOW_MS <= now) attempts().delete(key);
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordCounterLoginFailure(key: string, now = Date.now()): void {
  const current = attempts().get(key);
  const next = !current || current.firstFailureAt + WINDOW_MS <= now
    ? { failures: 1, firstFailureAt: now, blockedUntil: 0 }
    : { ...current, failures: current.failures + 1 };
  if (next.failures >= MAX_FAILURES) next.blockedUntil = now + BLOCK_MS;
  attempts().set(key, next);
  if (attempts().size > 2_000) {
    for (const [candidateKey, attempt] of attempts()) {
      if (attempt.blockedUntil <= now && attempt.firstFailureAt + WINDOW_MS <= now) attempts().delete(candidateKey);
    }
  }
}

export function clearCounterLoginFailures(key: string): void {
  attempts().delete(key);
}
