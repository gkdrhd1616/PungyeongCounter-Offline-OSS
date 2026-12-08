// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The one rate-discount formula of the TypeScript pricing code (WP4 PR7). Pure: number in, number out.

/**
 * The discount in won a rate in basis points (1/100 of a percent) takes off a list price:
 * `Math.round(listPriceWon * basisPoints / 10_000)`, the exact expression every pricing site wrote before.
 *
 * - Number arithmetic, halves round up (Math.round). No range check, no integer check and no clamp: each caller keeps
 *   its own validation, and an input outside it gives what the inline expression gave (including -0 for a negative half).
 * - For list prices 0..10,000,000 and rates 0..10,000 the product stays an exact integer, so the result equals
 *   PostgreSQL `round(list::numeric*bps/10000)` used by the migrations. The two differ only at negative halves.
 * - src/domain/intake-contracts.ts keeps its inline copy of this expression: it is also a source of the Windows
 *   offline intake and administrator packages, whose compile lists are bound to the carrier source table.
 */
export function discountWon(listPriceWon: number, basisPoints: number): number {
  return Math.round(listPriceWon * basisPoints / 10_000);
}

/**
 * a processing method's price rate applied to a catalog list price. A null rate or 100
 * keeps the list price exactly (no rounding, so a store that sets no rate sees no change). Any other rate rounds the
 * product to 10 won, halves up: `floor((listPriceWon * ratePercent + 500) / 1000) * 10`. Exact integer arithmetic for
 * list prices up to 2,147,483,647 and rates up to 1,000 (the product stays below 2^53).
 */
export function applyMethodPriceRate(listPriceWon: number, ratePercent: number | null): number {
  if (ratePercent === null || ratePercent === 100) return listPriceWon;
  return Math.floor((listPriceWon * ratePercent + 500) / 1000) * 10;
}
