// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

// OrderHub locker_events / independent witness metadata only. The source adapter
// verifies both committed copies before it removes actor and customer data.
const opaqueId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  .transform(value => value.toLowerCase());
const generation = z.number().int().positive().safe();
export const lockerWitnessRecordSchema = z.object({
  id: opaqueId,
  store: opaqueId,
  seq: generation,
  kind: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  tx: opaqueId.nullable(),
  data: z.object({
    generation: generation.optional(),
    codeGeneration: generation.optional(),
    slotId: opaqueId.optional(),
    issuanceId: opaqueId.optional(),
    correctionId: opaqueId.optional(),
    status: z.string().max(64).optional(),
    observed: z.string().max(64).optional(),
  }).strict(),
}).strict();
export type LockerWitnessRecord = z.infer<typeof lockerWitnessRecordSchema>;
export type LockerHandoffStatus = "STORAGE" | "ISSUED" | "DISPLAYED" | "HOLD";
export type LockerHandoffView = {
  status: LockerHandoffStatus;
  placed: boolean;
  storageRecordId: string | null;
  slotId: string | null;
  generation: number | null;
  codeGeneration: number | null;
  issuanceId: string | null;
  issuedRecordId: string | null;
  displayRecordId: string | null;
  lastSeq: number;
  holdReasons: string[];
  openCorrectionIds: string[];
  canClose: boolean;
};

const depositKinds = new Set([
  "RESERVED", "REALLOCATED", "REALLOCATION_BLOCKED", "DEPOSITED", "DEPOSIT_ISSUED", "DEPOSIT_DISPLAYED",
  "CONFIRM_COLLECTION", "RECOVER_DEPOSIT", "MAINTENANCE_MOVED", "MAINTENANCE_BLOCKED",
]);

/**
 * A complete, ordered, one-store stream from seq 1, including UNRELATED rows.
 * Calling this with a target-filtered page cannot prove that a hold was absent.
 * This function does not verify a witness, perform I/O, or make a ledger entry.
 * It must only consume the adapter's independently verified committed stream.
 */
export function deriveLockerHandoff(transactionId: string, records: readonly LockerWitnessRecord[]): LockerHandoffView {
  const target = opaqueId.safeParse(transactionId);
  const permanent = new Set<string>();
  const corrections = new Set<string>();
  const seenIds = new Map<string, string>();
  const seenSequences = new Map<number, string>();
  let store: string | null = null;
  let physicalHold = false;
  let placed = false;
  let storageRecordId: string | null = null;
  let slotId: string | null = null;
  let currentGeneration: number | null = null;
  let currentCodeGeneration: number | null = null;
  let issuanceId: string | null = null;
  let issuedRecordId: string | null = null;
  let displayRecordId: string | null = null;
  let lastSeq = 0;
  const hold = (reason: string) => { permanent.add(reason); };
  if (!target.success) hold("INVALID_TRANSACTION");
  if (!Array.isArray(records)) hold("INVALID_STREAM");

  // Historical unrelated events are part of the completeness proof. A lifetime
  // count limit here would permanently disable a store after enough activity.
  // The adapter owns bounded reads/time and the independently checked cursor.
  for (const raw of Array.isArray(records) ? records : []) {
    const parsed = lockerWitnessRecordSchema.safeParse(raw);
    if (!parsed.success) { hold("INVALID_RECORD"); break; }
    const record = parsed.data;
    const canonical = JSON.stringify(record);
    const prior = seenIds.get(record.id);
    if (prior !== undefined) {
      if (prior !== canonical) hold("EVENT_CONFLICT");
      continue;
    }
    if (seenSequences.has(record.seq)) { hold("SEQUENCE_CONFLICT"); break; }
    if (record.seq !== lastSeq + 1) { hold("SEQUENCE_GAP"); break; }
    if (store !== null && store !== record.store) { hold("STORE_MISMATCH"); break; }
    store = record.store;
    seenIds.set(record.id, canonical);
    seenSequences.set(record.seq, record.id);
    lastSeq = record.seq;
    if (record.kind === "UNRELATED") {
      if (record.tx !== null) hold("INVALID_UNRELATED_RECORD");
      continue;
    }
    if (record.tx === null) { hold("UNRECOGNIZED_STREAM_RECORD"); continue; }
    if (!target.success || record.tx !== target.data) continue;
    const data = record.data;
    if (depositKinds.has(record.kind)) {
      if (placed) hold("TRANSACTION_KIND_CONFLICT");
      continue;
    }
    if (record.kind === "STORE_PICKUP") {
      if (placed || data.generation === undefined || data.codeGeneration === undefined) {
        hold("INVALID_PLACEMENT");
        continue;
      }
      placed = true;
      storageRecordId = record.id;
      slotId = data.slotId ?? null;
      currentGeneration = data.generation;
      currentCodeGeneration = data.codeGeneration;
      continue;
    }
    if (!placed) { hold("MISSING_PICKUP_PLACEMENT"); continue; }

    const sameGeneration = data.generation === currentGeneration;
    const samePair = sameGeneration && data.codeGeneration === currentCodeGeneration;
    const oldPair = data.generation !== undefined && currentGeneration !== null && (
      data.generation < currentGeneration || (sameGeneration && data.codeGeneration !== undefined
        && currentCodeGeneration !== null && data.codeGeneration < currentCodeGeneration)
    );
    if (record.kind === "PICKUP_LINK_BOUND") {
      if (!sameGeneration) hold("INVALID_LINK_GENERATION");
      continue;
    }
    if (record.kind === "PICKUP_ISSUED") {
      if (oldPair) continue;
      if (!samePair || data.issuanceId === undefined) { hold("INVALID_ISSUANCE_GENERATION"); continue; }
      if (issuanceId !== null && issuanceId !== data.issuanceId) { hold("ISSUANCE_CONFLICT"); continue; }
      issuanceId = data.issuanceId;
      issuedRecordId ??= record.id;
      continue;
    }
    if (record.kind === "PICKUP_DISPLAYED") {
      // Old or different issuance receipts remain history, never closing proof.
      if (oldPair) continue;
      if (!samePair || data.issuanceId === undefined) { hold("INVALID_DISPLAY_GENERATION"); continue; }
      if (issuanceId === null) { hold("MISSING_ISSUANCE"); continue; }
      if (data.issuanceId === issuanceId) displayRecordId ??= record.id;
      continue;
    }
    if (record.kind === "DISPUTE" || record.kind === "RESOLVE") {
      if (data.correctionId === undefined || data.generation === undefined || currentGeneration === null
        || data.generation > currentGeneration) { hold("INVALID_CORRECTION"); continue; }
      if (record.kind === "DISPUTE") corrections.add(data.correctionId);
      else if (!corrections.delete(data.correctionId)) hold("UNKNOWN_CORRECTION");
      continue;
    }
    if (record.kind === "ROTATE_OCCUPIED_CODE") {
      if (!sameGeneration || currentCodeGeneration === null || data.codeGeneration !== currentCodeGeneration + 1) {
        hold("INVALID_GENERATION_CHANGE");
        continue;
      }
      // The current OH writer forbids a rotation after any issuance without a
      // Counter hold ACK. An unexpected such event must not silently re-close.
      if (issuanceId !== null) hold("UNACKNOWLEDGED_GENERATION_CHANGE");
      currentCodeGeneration = data.codeGeneration;
      issuanceId = null;
      issuedRecordId = null;
      displayRecordId = null;
      continue;
    }
    if (record.kind === "MAINTENANCE" || record.kind === "ROTATE_QR") {
      if (record.kind === "ROTATE_QR" && data.codeGeneration !== currentCodeGeneration) hold("INVALID_QR_GENERATION");
      physicalHold = true;
      continue;
    }
    if (record.kind === "VERIFY_OCCUPIED") {
      if (data.generation !== undefined && currentGeneration !== null && data.generation < currentGeneration) continue;
      if (!sameGeneration) { hold("INVALID_PHYSICAL_VERIFICATION"); continue; }
      physicalHold = false;
      continue;
    }
    if (record.kind === "CONFIRM_READY") {
      // OH has verified the current display and physically empty slot. Rotating
      // the freed slot's code must not erase this transaction's past handover.
      if (displayRecordId === null || corrections.size !== 0 || currentCodeGeneration === null
        || data.codeGeneration !== currentCodeGeneration + 1) hold("EMPTY_WITHOUT_CURRENT_DISPLAY");
      else physicalHold = false;
      continue;
    }
    hold("UNSUPPORTED_TRANSACTION_EVENT");
  }
  if (!placed) hold("NO_PICKUP_STORAGE");
  const reasons = [...permanent];
  if (physicalHold) reasons.push("PHYSICAL_REVIEW_REQUIRED");
  if (corrections.size) reasons.push("CORRECTION_OPEN");
  const status: LockerHandoffStatus = reasons.length ? "HOLD"
    : displayRecordId !== null ? "DISPLAYED" : issuanceId !== null ? "ISSUED" : "STORAGE";
  return { status, placed, storageRecordId, slotId, generation: currentGeneration, codeGeneration: currentCodeGeneration,
    issuanceId, issuedRecordId, displayRecordId, lastSeq, holdReasons: reasons,
    openCorrectionIds: [...corrections].sort(), canClose: status === "DISPLAYED" };
}
