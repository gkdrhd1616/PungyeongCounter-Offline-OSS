// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * (after ): a Counter intake is native-ledger-only (nothing
 * recorded = nothing received on Counter's screens,; F5 and C-1b do not use it,
 * ) only with server-readable evidence that it was created after this store switched to
 * Counter. Intakes from before the switch may have money outside the ledger.
 *
 * The evidence is the server runtime setting COUNTER_NATIVE_LEDGER_FROM: the store's switch instant, as exact UTC ISO
 * text with milliseconds (for example 2026-11-30T12:19:00.000Z). No instant is built into the code. Absent, empty or
 * malformed, no intake is native-ledger-only (fail closed), so every payment read stays as it was. Setting it is an
 * activation step for the operator; nothing here writes it.
 */
export const NATIVE_LEDGER_FROM_SETTING = "COUNTER_NATIVE_LEDGER_FROM";

const EXACT_UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function nativeLedgerFrom(environment: Readonly<Record<string, string | undefined>> = process.env): Date | null {
  const value = environment[NATIVE_LEDGER_FROM_SETTING];
  if (typeof value !== "string" || !EXACT_UTC_INSTANT.test(value)) return null;
  const instant = new Date(value);
  // A calendar-invalid text (2026-02-30…) parses to another day or not at all; only the exact round trip counts.
  return Number.isNaN(instant.getTime()) || instant.toISOString() !== value ? null : instant;
}

/** Whether an intake created at `createdAt` is after the switch; false whenever the setting is not usable. */
export function createdAfterNativeLedgerSwitch(createdAt: Date | string,
  environment: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const from = nativeLedgerFrom(environment);
  if (from === null) return false;
  const created = createdAt instanceof Date ? createdAt : new Date(createdAt);
  return !Number.isNaN(created.getTime()) && created.getTime() >= from.getTime();
}
