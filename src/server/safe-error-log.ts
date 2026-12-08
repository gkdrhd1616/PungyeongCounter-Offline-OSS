// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const SAFE_ERROR_NAMES = new Set([
  "AbortError",
  "AggregateError",
  "DatabaseError",
  "Error",
  "PostgresError",
  "RangeError",
  "SyntaxError",
  "TypeError",
]);

type SafeErrorMetadata = {
  name: string;
  code?: string;
  reason?: string;
};

// S5 price ledger: fixed names for the server-invariant codes, logged beside the code. No message
// or detail of the database error is ever logged.
const PRICE_LEDGER_REASONS: Readonly<Record<string, string>> = Object.freeze({
  P7100: "PRICE_OPERATION_REQUIRED",
  P7101: "PRICE_OPERATION_ALREADY_IN_TRANSACTION",
  P7102: "PRICE_OPERATION_RESULT_MISMATCH",
  P7103: "PRICE_HISTORY_APPEND_ONLY",
});

export function safeErrorMetadata(error: unknown): SafeErrorMetadata {
  const rawName = error instanceof Error ? error.name : "UnknownError";
  const name = SAFE_ERROR_NAMES.has(rawName) ? rawName : "Error";
  const rawCode = typeof error === "object" && error !== null && "code" in error
    ? (error as { code?: unknown }).code
    : undefined;
  const code = typeof rawCode === "string" && /^[A-Z0-9]{5}$/.test(rawCode)
    ? rawCode
    : undefined;

  if (!code) return { name };
  const reason = Object.hasOwn(PRICE_LEDGER_REASONS, code) ? PRICE_LEDGER_REASONS[code] : undefined;
  return reason ? { name, code, reason } : { name, code };
}
