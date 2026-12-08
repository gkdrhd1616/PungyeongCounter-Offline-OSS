// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";

/**
 * Keep this byte-for-byte compatible with the canonical request algorithm
 * originally embedded in PaymentPostingService. Object keys are sorted while
 * array order and JSON primitive representation are preserved.
 */
export function canonicalizePaymentOperation(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalizePaymentOperation).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalizePaymentOperation(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Hash only an already-validated operation value. */
export function hashPaymentOperation(value: unknown): string {
  return createHash("sha256").update(canonicalizePaymentOperation(value)).digest("hex");
}
