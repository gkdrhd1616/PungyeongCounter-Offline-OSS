// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";

import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { paymentIntakeSummary, paymentReadCtes, type PaymentIntakeRow } from "@/server/payment-service";
import { PAYMENT_SETTLEMENT_DIGEST_SQL, PAYMENT_SETTLEMENT_MARKS_READY_SQL } from "@/server/payment-settlement-sql";
import { safeErrorMetadata } from "@/server/safe-error-log";

/*
 * 결제 '확인 필요'를 미정산 접수만 계산. The only
 * writer of native_payment_settlement_marks (e2-0014): a basis-verified read cache of a derived fact; the ledger stays
 * the source. The payment read (payment-service.ts, paymentReadCtes unsettledOnly) skips the full derivation of an
 * intake only while its mark verifies (payment-settlement-sql.ts PAYMENT_SETTLEMENT_VERIFIED_SQL).
 *
 * Why a verified settled mark never hides an intake that needs attention:
 * - settled is paymentIntakeSummary(row).needsAttention === false, the payment read's own rule, called unchanged on a
 *   row of the payment read's own text (paymentReadCtes with an intake list). The rule is never re-coded here.
 * - The derivation and every basis value come from one statement, so the basis is exactly what the derivation read.
 * - The derivation of an intake depends on: the schema logic it calls (functions, triggers, views; the derivation
 *   digest covers all of schema public), intake_state, the intake's price inputs, its allocations and its 0원
 *   confirmations and invalidations. Allocations, price operation heads, confirmations and invalidations are append-only
 *   (immutability triggers), so their counts move whenever one is added. Every price input change of a confirmed intake
 *   needs a new price operation head in the same transaction (guard_intake_price_change P7100,
 *   prepare_native_item_process_line P0251, prepare_native_process_price_override P0262,
 *   prepare_native_group_price_override P0461, bind_price_operation_child); those guards are part of the digest. The
 *   intake's state, cancellation time and customer are copied onto the mark directly.
 * - laundry_intakes.version is also a derivation input: native_intake_price_history_is_current starts its chain at the
 *   current snapshot with ceiling version + 1 and follows edges whose after_version is below the ceiling. It is not part
 *   of the basis, because non-money writes (handoff, completion, storage, work state) bump it and settled intakes would
 *   go stale on 출고. That is safe: version only increases, and every history edge is written with its price operation
 *   head (counted), with after_version at most the intake version of that time. While the head count is unchanged, no
 *   edge has after_version above the version the mark was computed at, so a later higher ceiling admits exactly the same
 *   edges and is_current gives the same answer.
 * - The COUNTER_NATIVE_LEDGER_FROM setting only switches UNRECORDED and OUTSTANDING (both need attention); reflection
 *   holds and the old payment label only feed native_ledger_candidate; customer master data feeds display only.
 * Anything that moves without moving the basis (a write that bypasses triggers, session_replication_role = replica) is
 * outside this argument; the known such writers copy into an empty database (scripts/migrate-postgres-to-local-pglite.ts
 * copies the marks from the same snapshot; scripts/bootstrap-orderhub-ezhara-to-pglite.ts writes no marks).
 *
 * Writes: inside the caller's transaction, as its last step, under the store lock it already holds, in a SAVEPOINT. An
 * error rolls back to the savepoint and logs safe metadata only, so the money write still commits and the old mark
 * stays stale by basis (fail closed). Only settled rows are inserted; an existing row is updated either way; a row that
 * would not change is not written. Never called from a GET, polling, page load, startup or preview.
 */

/** One intake's computed mark: the derivation's settled answer and the basis it read, as exact text where it is a time. */
export type PaymentSettlementMark = {
  intakeId: string;
  settled: boolean;
  derivationDigest: string;
  basisIntakeState: "CONFIRMED" | "CANCELLED";
  /** Exact timestamptz text from this session, never a JS Date (microseconds must survive). */
  basisCancelledAt: string | null;
  basisCustomerId: string;
  basisTotalWon: string | null;
  basisPricingComplete: boolean | null;
  basisPricingHasStartingPrice: boolean | null;
  basisPriceOperationCount: string;
  basisAllocationCount: string;
  basisNoChargeConfirmationCount: string;
  basisNoChargeInvalidationCount: string;
};

type MarkRow = PaymentIntakeRow & {
  basis_cancelled_at: string | null;
  basis_price_operation_count: string;
  basis_allocation_count: string;
  basis_no_charge_confirmation_count: string;
  basis_no_charge_invalidation_count: string;
  derivation_digest: string;
};

// One statement: the payment read's own derivation of exactly these intakes, the basis, and the digest.
const COMPUTE_SQL = `${paymentReadCtes({ intakeIdsParameter: 6 })}
SELECT facts.*,
  intake.cancelled_at::text AS basis_cancelled_at,
  (SELECT count(*) FROM price_operations operation
    WHERE operation.store_id = $1::uuid AND operation.intake_id = facts.intake_id)::text AS basis_price_operation_count,
  (SELECT count(*) FROM native_payment_allocations allocation
    WHERE allocation.store_id = $1::uuid AND allocation.intake_id = facts.intake_id)::text AS basis_allocation_count,
  (SELECT count(*) FROM native_no_charge_confirmations confirmation
    WHERE confirmation.store_id = $1::uuid AND confirmation.intake_id = facts.intake_id)::text
    AS basis_no_charge_confirmation_count,
  (SELECT count(*) FROM native_no_charge_invalidations invalidation
    JOIN native_no_charge_confirmations confirmation
      ON confirmation.store_id = invalidation.store_id AND confirmation.id = invalidation.id
    WHERE invalidation.store_id = $1::uuid AND confirmation.intake_id = facts.intake_id)::text
    AS basis_no_charge_invalidation_count,
  digest.value AS derivation_digest
FROM intake_facts facts
JOIN laundry_intakes intake ON intake.store_id = $1::uuid AND intake.id = facts.intake_id
CROSS JOIN (SELECT ${PAYMENT_SETTLEMENT_DIGEST_SQL} AS value) digest
ORDER BY facts.intake_id`;

const MARK_COLUMNS = `settled, derivation_digest, basis_intake_state, basis_cancelled_at, basis_customer_id, basis_total_won,
  basis_pricing_complete, basis_pricing_has_starting_price, basis_price_operation_count, basis_allocation_count,
  basis_no_charge_confirmation_count, basis_no_charge_invalidation_count`;
const INPUT_RECORD = `input(intake_id uuid, settled boolean, derivation_digest text, basis_intake_state text,
  basis_cancelled_at text, basis_customer_id uuid, basis_total_won bigint, basis_pricing_complete boolean,
  basis_pricing_has_starting_price boolean, basis_price_operation_count bigint, basis_allocation_count bigint,
  basis_no_charge_confirmation_count bigint, basis_no_charge_invalidation_count bigint)`;
const INPUT_VALUES = `input.settled, input.derivation_digest, input.basis_intake_state::intake_state,
  input.basis_cancelled_at::timestamptz, input.basis_customer_id, input.basis_total_won, input.basis_pricing_complete,
  input.basis_pricing_has_starting_price, input.basis_price_operation_count, input.basis_allocation_count,
  input.basis_no_charge_confirmation_count, input.basis_no_charge_invalidation_count`;
const EXCLUDED_VALUES = MARK_COLUMNS.split(",").map((column) => `EXCLUDED.${column.trim()}`).join(", ");
const CURRENT_VALUES = MARK_COLUMNS.split(",").map((column) => `mark.${column.trim()}`).join(", ");

/**
 * Upsert for the store bound as $1 from the jsonb array $2. Only settled rows are inserted; an existing row is updated
 * either way; an unchanged row is not written. With $3 true (the repair command), an existing row is replaced only when
 * every new basis count is at least the stored one, so an older computation never overwrites a fresher writer mark.
 */
const UPSERT_SQL = `WITH written AS (
  INSERT INTO native_payment_settlement_marks AS mark (store_id, intake_id, ${MARK_COLUMNS}, computed_at)
  SELECT $1::uuid, input.intake_id, ${INPUT_VALUES}, clock_timestamp()
  FROM jsonb_to_recordset($2::jsonb) AS ${INPUT_RECORD}
  WHERE input.settled OR EXISTS (SELECT 1 FROM native_payment_settlement_marks existing
    WHERE existing.store_id = $1::uuid AND existing.intake_id = input.intake_id)
  ON CONFLICT (store_id, intake_id) DO UPDATE SET (${MARK_COLUMNS}, computed_at) = (${EXCLUDED_VALUES}, clock_timestamp())
  WHERE (${CURRENT_VALUES}) IS DISTINCT FROM (${EXCLUDED_VALUES})
    AND (NOT $3::boolean OR (EXCLUDED.basis_price_operation_count >= mark.basis_price_operation_count
      AND EXCLUDED.basis_allocation_count >= mark.basis_allocation_count
      AND EXCLUDED.basis_no_charge_confirmation_count >= mark.basis_no_charge_confirmation_count
      AND EXCLUDED.basis_no_charge_invalidation_count >= mark.basis_no_charge_invalidation_count))
  RETURNING 1
) SELECT count(*)::integer AS changed FROM written`;

const SAVEPOINT = "payment_settlement_marks";

/** Whether this schema has the marks table. */
export async function paymentSettlementMarksReady(executor: QueryExecutor): Promise<boolean> {
  return (await executor.query<{ ready: boolean }>(PAYMENT_SETTLEMENT_MARKS_READY_SQL)).rows[0]?.ready === true;
}

/**
 * The marks of these intakes of the store, as the payment read derives them now, in one statement (no write). An id
 * that is not a confirmed or cancelled intake of this store has no entry.
 */
export async function computePaymentSettlementMarks(
  executor: QueryExecutor,
  storeId: string,
  intakeIds: readonly string[],
): Promise<PaymentSettlementMark[]> {
  const ids = [...new Set(intakeIds)].sort();
  if (ids.length === 0) return [];
  const rows = (await executor.query<MarkRow>(COMPUTE_SQL, [storeId, null, "", "", null, ids])).rows;
  return rows.map((row) => ({
    intakeId: row.intake_id,
    settled: paymentIntakeSummary(row).needsAttention === false,
    derivationDigest: row.derivation_digest,
    basisIntakeState: row.intake_state as PaymentSettlementMark["basisIntakeState"],
    basisCancelledAt: row.basis_cancelled_at,
    basisCustomerId: row.customer_id,
    basisTotalWon: row.total_won,
    basisPricingComplete: row.pricing_complete,
    basisPricingHasStartingPrice: row.pricing_has_starting_price,
    basisPriceOperationCount: row.basis_price_operation_count,
    basisAllocationCount: row.basis_allocation_count,
    basisNoChargeConfirmationCount: row.basis_no_charge_confirmation_count,
    basisNoChargeInvalidationCount: row.basis_no_charge_invalidation_count,
  }));
}

/**
 * Writes computed marks for the store; returns how many rows changed. `monotonic` (the repair command) keeps a stored
 * row whose basis counts are higher than the new ones. The caller owns the transaction and the store lock.
 */
export async function writePaymentSettlementMarks(
  tx: QueryExecutor,
  storeId: string,
  marks: readonly PaymentSettlementMark[],
  options: { monotonic?: boolean } = {},
): Promise<number> {
  if (marks.length === 0) return 0;
  const input = marks.map((mark) => ({
    intake_id: mark.intakeId, settled: mark.settled, derivation_digest: mark.derivationDigest,
    basis_intake_state: mark.basisIntakeState, basis_cancelled_at: mark.basisCancelledAt,
    basis_customer_id: mark.basisCustomerId, basis_total_won: mark.basisTotalWon,
    basis_pricing_complete: mark.basisPricingComplete, basis_pricing_has_starting_price: mark.basisPricingHasStartingPrice,
    basis_price_operation_count: mark.basisPriceOperationCount, basis_allocation_count: mark.basisAllocationCount,
    basis_no_charge_confirmation_count: mark.basisNoChargeConfirmationCount,
    basis_no_charge_invalidation_count: mark.basisNoChargeInvalidationCount,
  }));
  const result = await tx.query<{ changed: number }>(UPSERT_SQL, [storeId, JSON.stringify(input), options.monotonic === true]);
  return result.rows[0]?.changed ?? 0;
}

const EXISTING_SQL = `SELECT intake_id::text AS intake_id, settled, derivation_digest,
  basis_intake_state::text AS basis_intake_state, basis_cancelled_at::text AS basis_cancelled_at,
  basis_customer_id::text AS basis_customer_id, basis_total_won::text AS basis_total_won, basis_pricing_complete,
  basis_pricing_has_starting_price, basis_price_operation_count::text AS basis_price_operation_count,
  basis_allocation_count::text AS basis_allocation_count,
  basis_no_charge_confirmation_count::text AS basis_no_charge_confirmation_count,
  basis_no_charge_invalidation_count::text AS basis_no_charge_invalidation_count
FROM native_payment_settlement_marks WHERE store_id = $1::uuid AND intake_id = ANY($2::uuid[]) ORDER BY intake_id`;

type ExistingRow = {
  intake_id: string; settled: boolean; derivation_digest: string; basis_intake_state: PaymentSettlementMark["basisIntakeState"];
  basis_cancelled_at: string | null; basis_customer_id: string; basis_total_won: string | null;
  basis_pricing_complete: boolean | null; basis_pricing_has_starting_price: boolean | null;
  basis_price_operation_count: string; basis_allocation_count: string; basis_no_charge_confirmation_count: string;
  basis_no_charge_invalidation_count: string;
};

/** The stored marks of these intakes of the store, in the same text form as computePaymentSettlementMarks (no write). */
export async function readPaymentSettlementMarks(
  executor: QueryExecutor,
  storeId: string,
  intakeIds: readonly string[],
): Promise<Map<string, PaymentSettlementMark>> {
  const ids = [...new Set(intakeIds)].sort();
  if (ids.length === 0) return new Map();
  const rows = (await executor.query<ExistingRow>(EXISTING_SQL, [storeId, ids])).rows;
  return new Map(rows.map((row) => [row.intake_id, {
    intakeId: row.intake_id, settled: row.settled, derivationDigest: row.derivation_digest,
    basisIntakeState: row.basis_intake_state, basisCancelledAt: row.basis_cancelled_at, basisCustomerId: row.basis_customer_id,
    basisTotalWon: row.basis_total_won, basisPricingComplete: row.basis_pricing_complete,
    basisPricingHasStartingPrice: row.basis_pricing_has_starting_price,
    basisPriceOperationCount: row.basis_price_operation_count, basisAllocationCount: row.basis_allocation_count,
    basisNoChargeConfirmationCount: row.basis_no_charge_confirmation_count,
    basisNoChargeInvalidationCount: row.basis_no_charge_invalidation_count,
  }]));
}

const BASIS_FIELDS = ["basisIntakeState", "basisCancelledAt", "basisCustomerId", "basisTotalWon", "basisPricingComplete",
  "basisPricingHasStartingPrice", "basisPriceOperationCount", "basisAllocationCount", "basisNoChargeConfirmationCount",
  "basisNoChargeInvalidationCount"] as const;

/** How a stored mark stands against the one computed now: missing, another digest, another basis, and whether a write changes it. */
export function comparePaymentSettlementMark(computed: PaymentSettlementMark, stored: PaymentSettlementMark | undefined) {
  if (!stored) return { missing: true, wrongDigest: false, stale: false, wouldChange: computed.settled };
  const wrongDigest = stored.derivationDigest !== computed.derivationDigest;
  const stale = BASIS_FIELDS.some((field) => stored[field] !== computed[field]);
  return { missing: false, wrongDigest, stale, wouldChange: wrongDigest || stale || stored.settled !== computed.settled };
}

/** The repair command's counts. Counts only: no intake, customer or amount leaves the command. */
export type PaymentSettlementRepairCounts = {
  scanned: number; missing: number; stale: number; wrongDigest: number; settled: number; unsettled: number;
  wouldChange: number; changed: number; batches: number;
};

export const PAYMENT_SETTLEMENT_REPAIR_BATCH = Object.freeze({ default: 200, max: 1000 });

const CANDIDATES_SQL = `SELECT id::text AS id FROM laundry_intakes
WHERE store_id = $1::uuid AND intake_state IN ('CONFIRMED', 'CANCELLED') AND ($2::uuid IS NULL OR id > $2::uuid)
ORDER BY id LIMIT $3::integer`;

/**
 * item 1 (D6), the operator repair and backfill behind scripts/payment-settlement-marks.ts; never called
 * from app code. The store is the caller's server-runtime store. Keyset batches over the store's confirmed and cancelled
 * intakes; each batch is computed in its own REPEATABLE READ READ ONLY transaction, outside every lock (the stored basis
 * keeps that safe). Dry run (the default) writes nothing. With apply, each batch is written in a short transaction under
 * the store lock (the writers' lock order, so no deadlock with a payment), and a stored row is replaced only when every
 * new basis count is at least the stored one, so an older computation never overwrites a fresher writer mark. A second
 * apply changes nothing.
 */
function repairBatchSize(batchSize: number = PAYMENT_SETTLEMENT_REPAIR_BATCH.default): number {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > PAYMENT_SETTLEMENT_REPAIR_BATCH.max) {
    throw new RangeError(`batch size must be 1 to ${PAYMENT_SETTLEMENT_REPAIR_BATCH.max}`);
  }
  return batchSize;
}

async function assertRepairReady(database: LaundryDatabase, storeId: string): Promise<void> {
  const ready = (await database.query<{ store: boolean; marks: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM stores WHERE id = $1::uuid) AS store,
      to_regclass('public.native_payment_settlement_marks') IS NOT NULL AS marks`, [storeId])).rows[0];
  if (!ready?.store) throw new Error("PAYMENT_SETTLEMENT_REPAIR_STORE_NOT_FOUND");
  if (!ready.marks) throw new Error("PAYMENT_SETTLEMENT_MARKS_NOT_READY");
}

const LOCK_STORE_SQL = "SELECT id FROM stores WHERE id = $1::uuid FOR UPDATE";

export async function repairPaymentSettlementMarks(
  database: LaundryDatabase,
  storeId: string,
  options: { apply: boolean; batchSize?: number },
): Promise<PaymentSettlementRepairCounts> {
  const batchSize = repairBatchSize(options.batchSize);
  await assertRepairReady(database, storeId);
  const counts: PaymentSettlementRepairCounts = {
    scanned: 0, missing: 0, stale: 0, wrongDigest: 0, settled: 0, unsettled: 0, wouldChange: 0, changed: 0, batches: 0,
  };
  let after: string | null = null;
  for (;;) {
    const batch = await database.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const ids = (await tx.query<{ id: string }>(CANDIDATES_SQL, [storeId, after, batchSize])).rows.map((row) => row.id);
      const computed = await computePaymentSettlementMarks(tx, storeId, ids);
      return { ids, computed, stored: await readPaymentSettlementMarks(tx, storeId, ids) };
    });
    if (batch.ids.length === 0) break;
    counts.batches += 1;
    counts.scanned += batch.computed.length;
    for (const mark of batch.computed) {
      const status = comparePaymentSettlementMark(mark, batch.stored.get(mark.intakeId));
      if (status.missing) counts.missing += 1;
      if (status.wrongDigest) counts.wrongDigest += 1;
      if (status.stale) counts.stale += 1;
      if (status.wouldChange) counts.wouldChange += 1;
      if (mark.settled) counts.settled += 1; else counts.unsettled += 1;
    }
    if (options.apply && batch.computed.some((mark) => comparePaymentSettlementMark(mark, batch.stored.get(mark.intakeId)).wouldChange)) {
      counts.changed += await database.transaction(async (tx) => {
        if (!(await tx.query(LOCK_STORE_SQL, [storeId])).rows[0]) throw new Error("PAYMENT_SETTLEMENT_REPAIR_STORE_NOT_FOUND");
        return writePaymentSettlementMarks(tx, storeId, batch.computed, { monotonic: true });
      });
    }
    if (batch.ids.length < batchSize) break;
    after = batch.ids[batch.ids.length - 1];
  }
  return counts;
}

/*
 * 2단계: the fix writes exactly what its preview showed, never more.
 * The preview is the repair's dry run (same batches, same READ ONLY transactions, no lock, no write) that also keeps, for
 * each intake that would change, a fingerprint of the stored mark it saw and of the mark it would write. Apply takes only
 * those intakes, batch by batch; in each batch's write transaction it takes the store lock (the writers' lock order),
 * recomputes and rereads exactly those intakes, and writes the batch only when every fingerprint is unchanged. Any
 * difference (a payment, cancellation or writer recompute after the preview) stops the run before that batch is written:
 * earlier batches stay written, each exactly as previewed. Intakes outside the preview are never written by apply.
 *
 * Any other stop keeps what is known: batches whose COMMIT returned are confirmed; a batch that
 * failed inside its transaction body was rolled back (no COMMIT is ever sent for it); a batch whose body finished but
 * whose COMMIT did not return is unknown, and its written count is reported as unconfirmed. Nothing after it is tried.
 */

/** intakeId → fingerprint of (stored mark seen, mark to write). Opaque to callers; counts and ids never leave the server. */
export type PaymentSettlementPreviewedChanges = ReadonlyMap<string, string>;

/** Apply found a batch that no longer matches the preview; that batch and later ones were not written. */
export class PaymentSettlementPreviewChangedError extends Error {
  constructor(readonly checked: number, readonly changed: number) {
    super("PAYMENT_SETTLEMENT_PREVIEW_CHANGED");
    this.name = "PaymentSettlementPreviewChangedError";
  }
}

/**
 * Apply stopped on an error. checked/changed count only batches whose COMMIT returned. unconfirmed is the number of marks
 * written in the one batch whose COMMIT was sent but did not return (written or not, Counter cannot tell); 0 when the
 * stop came before that batch's COMMIT, so that batch was rolled back. No later batch was tried.
 */
export class PaymentSettlementApplyInterruptedError extends Error {
  constructor(readonly checked: number, readonly changed: number, readonly unconfirmed: number, cause: unknown) {
    super("PAYMENT_SETTLEMENT_APPLY_INTERRUPTED", { cause });
    this.name = "PaymentSettlementApplyInterruptedError";
  }
}

const MARK_FIELDS = ["intakeId", "settled", "derivationDigest", ...BASIS_FIELDS] as const;

function markChangeFingerprint(stored: PaymentSettlementMark | undefined, computed: PaymentSettlementMark): string {
  const row = (mark: PaymentSettlementMark | undefined) => mark ? MARK_FIELDS.map((field) => mark[field]) : null;
  return createHash("sha256").update(JSON.stringify([row(stored), row(computed)])).digest("hex");
}

export async function previewPaymentSettlementMarkChanges(
  database: LaundryDatabase,
  storeId: string,
  options: { batchSize?: number } = {},
): Promise<{ scanned: number; changes: Map<string, string> }> {
  const batchSize = repairBatchSize(options.batchSize);
  await assertRepairReady(database, storeId);
  const changes = new Map<string, string>();
  let scanned = 0;
  let after: string | null = null;
  for (;;) {
    const batch = await database.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const ids = (await tx.query<{ id: string }>(CANDIDATES_SQL, [storeId, after, batchSize])).rows.map((row) => row.id);
      return { ids, computed: await computePaymentSettlementMarks(tx, storeId, ids), stored: await readPaymentSettlementMarks(tx, storeId, ids) };
    });
    scanned += batch.computed.length;
    for (const mark of batch.computed) {
      const stored = batch.stored.get(mark.intakeId);
      if (comparePaymentSettlementMark(mark, stored).wouldChange) changes.set(mark.intakeId, markChangeFingerprint(stored, mark));
    }
    if (batch.ids.length < batchSize) break;
    after = batch.ids[batch.ids.length - 1];
  }
  return { scanned, changes };
}

export async function applyPreviewedPaymentSettlementMarkChanges(
  database: LaundryDatabase,
  storeId: string,
  changes: PaymentSettlementPreviewedChanges,
  options: { batchSize?: number } = {},
): Promise<{ checked: number; changed: number }> {
  const batchSize = repairBatchSize(options.batchSize);
  const ids = [...changes.keys()].sort();
  let checked = 0;
  let changed = 0;
  // Marks written by the current batch's finished transaction body; set only when nothing but its COMMIT is left.
  let awaitingCommit = 0;
  try {
    await assertRepairReady(database, storeId);
    for (let start = 0; start < ids.length; start += batchSize) {
      const chunk = ids.slice(start, start + batchSize);
      const written = await database.transaction(async (tx) => {
        if (!(await tx.query(LOCK_STORE_SQL, [storeId])).rows[0]) throw new Error("PAYMENT_SETTLEMENT_REPAIR_STORE_NOT_FOUND");
        const computed = await computePaymentSettlementMarks(tx, storeId, chunk);
        const stored = await readPaymentSettlementMarks(tx, storeId, chunk);
        const byId = new Map(computed.map((mark) => [mark.intakeId, mark]));
        const unchanged = chunk.every((id) => {
          const mark = byId.get(id);
          return mark !== undefined && markChangeFingerprint(stored.get(id), mark) === changes.get(id);
        });
        if (!unchanged) return null;
        const count = await writePaymentSettlementMarks(tx, storeId, computed, { monotonic: true });
        awaitingCommit = count;
        return count;
      });
      awaitingCommit = 0;
      if (written === null) throw new PaymentSettlementPreviewChangedError(checked, changed);
      checked += chunk.length;
      changed += written;
    }
  } catch (error) {
    if (error instanceof PaymentSettlementPreviewChangedError) throw error;
    throw new PaymentSettlementApplyInterruptedError(checked, changed, awaitingCommit, error);
  }
  return { checked, changed };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * For a writer that must not import the payment read: IntakeService is a W11 SDK input (the workspace preparation
 * command and the device closure capture its exact imports), so its one app caller, PATCH /api/intakes/[id], wraps the
 * database instead, when an external integration is absent. Every transaction the wrapped
 * service opens ends with recomputePaymentSettlementMarks for that intake, after the service's own work, inside the same
 * transaction and its store lock. A failed service call throws before it, so nothing is recomputed for a rolled-back
 * write. An id that is not a uuid matches no intake and is skipped.
 */
export function withPaymentSettlementMarkRecompute(database: LaundryDatabase, storeId: string, intakeId: string): LaundryDatabase {
  return {
    query: (sql, parameters) => database.query(sql, parameters),
    transaction: (callback) => database.transaction(async (tx) => {
      const result = await callback(tx);
      if (UUID_PATTERN.test(intakeId)) await recomputePaymentSettlementMarks(tx, storeId, [intakeId.toLowerCase()]);
      return result;
    }),
  };
}

/**
 * The last step of a writer's transaction, under the store lock the writer already holds: recompute the marks of the
 * intakes it changed. Skipped when the marks table is absent (an unmigrated device). Runs in a SAVEPOINT; an error rolls
 * back to it and is logged with safe metadata only, so the caller's write still commits and the old mark stays stale.
 */
export async function recomputePaymentSettlementMarks(
  tx: QueryExecutor,
  storeId: string,
  intakeIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(intakeIds)].sort();
  if (ids.length === 0) return;
  if (!(await paymentSettlementMarksReady(tx))) return;
  await tx.query(`SAVEPOINT ${SAVEPOINT}`);
  try {
    await writePaymentSettlementMarks(tx, storeId, await computePaymentSettlementMarks(tx, storeId, ids));
  } catch (error) {
    console.error("payment settlement marks not recomputed", safeErrorMetadata(error));
    await tx.query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
  }
  await tx.query(`RELEASE SAVEPOINT ${SAVEPOINT}`);
}
