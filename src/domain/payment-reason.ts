// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Match PostgreSQL btrim(text): only U+0020 is removed, not Unicode whitespace. */
export function normalizePaymentReason(value: string): string {
  return value.replace(/^ +| +$/g, "");
}

/** PostgreSQL length(text) counts code points, not UTF-16 units or graphemes. */
export function paymentReasonLength(value: string): number {
  return [...normalizePaymentReason(value)].length;
}

export function isPaymentReasonValid(value: string): boolean {
  const length = paymentReasonLength(value);
  // Preserve the previous input guard against whitespace-only audit reasons.
  // This is stricter than SQL length validation; it never rewrites stored text.
  return length >= 4 && length <= 500 && value.trim().length > 0;
}
