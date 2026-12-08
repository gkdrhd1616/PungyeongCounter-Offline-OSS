// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";

import { maskCustomerPhone, normalizeCustomerFullPhone } from "@/domain/customer-identity";
import {
  paymentLedgerDetailResponseSchema,
  paymentLedgerListMoreResponseSchema,
  paymentLedgerListResponseSchema,
  paymentLedgerSearchSchema,
  paymentAttentionSummaryResponseSchema,
  paymentHandoffSummarySchema,
  paymentIntakeSummarySchema,
  paymentLedgerSummarySchema,
  type PaymentAttentionSummaryResponse,
  type PaymentCustomerScope,
  type PaymentHandoffSummary,
  type PaymentIntakeSummary,
  type PaymentLedgerDetailResponse,
  type PaymentLedgerEntry,
  type PaymentLedgerListMoreResponse,
  type PaymentLedgerListResponse,
  type PaymentLedgerSearch,
  type PaymentLedgerSummary,
} from "@/domain/payment-contracts";
import {
  decodePaymentListCursor, encodePaymentListCursor, isPagedPaymentListSearch, PAYMENT_LIST_PAGE_SIZE, type PaymentListCursor,
} from "@/domain/payment-list-page";
import {
  dayCloseDateSchema, dayCloseReportSchema, dayCloseWeekSchema, type DayCloseReport, type DayCloseWeekReport,
} from "@/domain/day-close-contracts";
import { derivePaymentReadFacts, summarizePaymentIntakes } from "@/domain/payment-ledger";
import { receivableDisplay, receivableTotalWon, type ReceivableDisplay } from "@/domain/receivable-display";
import { todayReceivedResponseSchema, type TodayReceivedResponse } from "@/domain/today-received-contracts";
import {
  todayUnitPriceResponseSchema, type TodayUnitPriceRange, type TodayUnitPriceResponse,
} from "@/domain/today-unit-price-contracts";
import {
  customSalesPeriod, previousSalesPeriod, SALES_ANALYSIS_MAX_DAYS, salesAnalysisResponseSchema, salesPeriod,
  type SalesAnalysisResponse, type SalesPeriodKind,
} from "@/domain/store-sales-analysis";
import type { LaundryDatabase, QueryExecutor } from "@/server/database";
import { readDayCloseCounts, readDayCloseWeek } from "@/server/day-close-counts";
import { IntakeServiceError } from "@/server/errors";
import { createdAfterNativeLedgerSwitch } from "@/server/native-ledger-cutover";
import { PAYMENT_SETTLEMENT_DIGEST_CTE, PAYMENT_SETTLEMENT_VERIFIED_SQL } from "@/server/payment-settlement-sql";
import { readTodayReceived } from "@/server/payment-today-received";
import { readStoreSalesDays, readStoreSalesTopItems, readStoreToday } from "@/server/store-sales-analysis";
import { readTodayUnitPrices } from "@/server/today-unit-prices";
import { safeErrorMetadata } from "@/server/safe-error-log";

export type PaymentIntakeRow = {
  intake_id: string;
  intake_no: string;
  customer_id: string;
  customer_name: string;
  customer_phone: string | null;
  created_at: Date | string;
  intake_state: PaymentIntakeSummary["intakeState"];
  total_won: string;
  pricing_complete: boolean;
  pricing_has_starting_price: boolean;
  legacy_payment_state: PaymentIntakeSummary["legacyPaymentState"];
  payment_count: number;
  reversal_count: number;
  received_won: string;
  cancelled_won: string;
  refunded_won: string;
  pricing_snapshot_changed: boolean;
  ledger_revision: string;
  no_charge_confirmed?: boolean;
  // Absent (a row not read through intake_facts) is not a native-ledger candidate.
  native_ledger_candidate?: boolean;
};

type DetailEntry = PaymentLedgerEntry & Record<string, unknown>;
type DetailRow = PaymentIntakeRow & { entries: DetailEntry[] };
type DetailAnnotations = Pick<PaymentLedgerEntry, "offlineDelivery" | "mobilePaymentHoldResolved">;
export type PaymentLedgerDetailExtension = {
  // Supplied by a trusted implementation, never by a request or user input.
  entryFieldsSql: string;
  read(database: QueryExecutor, storeId: string, entries: readonly DetailEntry[]): Promise<ReadonlyMap<string, DetailAnnotations>>;
};
type CustomerScopedListRow = {
  scope_customer_id: string;
  scope_customer_name: string;
  scope_customer_phone: string | null;
  intake_rows: PaymentIntakeRow[];
};

export type PaymentReadCtesOptions = {
  /**
   * UI1-07: bind parameter number ($N) of one exact customer ID. Present only for
   * a customer-scoped read, so that read never prices every intake in the store.
   * Absent, the text is exactly PAYMENT_READ_CTES (write and handoff paths).
   */
  customerParameter?: number;
  /**
   * 흐름 8차 PR B 2부: bind parameter number ($N) of a uuid[] of exact customer IDs (one page of today's or a search's
   * customers), so the per-customer 미수 read prices only those customers' intakes. Never together with
   * customerParameter. Absent, the text is exactly PAYMENT_READ_CTES.
   */
  customerIdsParameter?: number;
  /**
   * item 1: bind parameter number ($N) of a uuid[] of exact intake IDs, so the read derives only those
   * intakes (the settlement mark writer, payment-settlement-marks.ts). Never together with a customer scope. Absent, the
   * text is exactly PAYMENT_READ_CTES.
   */
  intakeIdsParameter?: number;
  /**
   * item 1: leave out the intakes whose settlement mark verifies (payment-settlement-sql.ts
   * PAYMENT_SETTLEMENT_VERIFIED_SQL), so only possibly unsettled intakes are priced. A left-out intake is one the read
   * derived as settled on exactly its current basis; every intake that is still read is derived as before. Needs the
   * marks table (PAYMENT_SETTLEMENT_MARKS_READY_SQL): the caller keeps the old text where it is absent. Absent or false,
   * the text is exactly PAYMENT_READ_CTES.
   */
  unsettledOnly?: boolean;
};

/**
 * The search predicate of scoped_intakes over `intake` and `customer` (binds $3 query, $4 ILIKE literal, $5 full phone).
 * item 1 (D7): the price-free page read uses the very same text, so a page and the derivation admit the
 * same intakes.
 */
const PAYMENT_READ_SEARCH_PREDICATE = `(
      $3::text = ''
      OR COALESCE(intake.customer_name_snapshot, customer.name) ILIKE $4::text ESCAPE '\\'
      OR customer.name ILIKE $4::text ESCAPE '\\'
      OR intake.intake_no ILIKE $4::text ESCAPE '\\'
      OR ($5::text IS NOT NULL AND (
        regexp_replace(COALESCE(intake.customer_phone_snapshot, ''), '[^0-9]', '', 'g') = $5::text
        OR regexp_replace(COALESCE(customer.phone_normalized, ''), '[^0-9]', '', 'g') = $5::text
      ))
      OR EXISTS (
        SELECT 1 FROM laundry_items item
        JOIN tag_assignments tag ON tag.laundry_item_id = item.id AND tag.store_id = item.store_id
        WHERE item.store_id = intake.store_id AND item.intake_id = intake.id
          AND tag.tag_label ILIKE $4::text ESCAPE '\\'
      )
    )`;

/** valid_allocations of the store bound as $1 (no pricing); shared by the derivation and the price-free page read. */
function paymentValidAllocationsCte(allocationCustomer: string): string {
  return `valid_allocations AS (
  SELECT allocation.*, header.operation_kind, intake.intake_no
  FROM native_payment_allocations allocation
  JOIN native_payment_headers header
    ON header.id = allocation.payment_id AND header.store_id = allocation.store_id
    AND header.customer_id = allocation.customer_id
  JOIN laundry_intakes intake
    ON intake.id = allocation.intake_id AND intake.store_id = allocation.store_id
    AND intake.customer_id = allocation.customer_id
  JOIN customers customer
    ON customer.id = intake.customer_id AND customer.store_id = intake.store_id
  WHERE allocation.store_id = $1::uuid${allocationCustomer}
    AND header.provenance = 'COUNTER_NATIVE' AND header.currency = 'KRW'
)`;
}

// Every ownership join is explicit, including older native rows whose original
// schema used single-column FKs. A corrupt cross-store relation must not expose
// another store's customer, intake, item, or tag through search/detail.
export function paymentReadCtes(options: PaymentReadCtesOptions = {}): string {
  const customerParameter = options.customerParameter;
  const customerIdsParameter = options.customerIdsParameter;
  const intakeIdsParameter = options.intakeIdsParameter;
  for (const [name, parameter] of [["customerParameter", customerParameter], ["customerIdsParameter", customerIdsParameter],
    ["intakeIdsParameter", intakeIdsParameter]] as const) {
    if (parameter !== undefined && (!Number.isSafeInteger(parameter) || parameter < 6)) {
      throw new RangeError(`${name} must be a bind number after the five shared read parameters`);
    }
  }
  if (customerParameter !== undefined && customerIdsParameter !== undefined) {
    throw new RangeError("a payment read is scoped to one customer or to a customer list, never both");
  }
  if (intakeIdsParameter !== undefined && (customerParameter !== undefined || customerIdsParameter !== undefined)) {
    throw new RangeError("a payment read is scoped to an intake list or to customers, never both");
  }
  const intakeCustomer = customerParameter !== undefined ? `\n    AND intake.customer_id = $${customerParameter}::uuid`
    : customerIdsParameter !== undefined ? `\n    AND intake.customer_id = ANY($${customerIdsParameter}::uuid[])`
    : intakeIdsParameter !== undefined ? `\n    AND intake.id = ANY($${intakeIdsParameter}::uuid[])` : "";
  const allocationCustomer = customerParameter !== undefined ? `\n    AND allocation.customer_id = $${customerParameter}::uuid`
    : customerIdsParameter !== undefined ? `\n    AND allocation.customer_id = ANY($${customerIdsParameter}::uuid[])`
    : intakeIdsParameter !== undefined ? `\n    AND allocation.intake_id = ANY($${intakeIdsParameter}::uuid[])` : "";
  const head = options.unsettledOnly === true ? `WITH ${PAYMENT_SETTLEMENT_DIGEST_CTE}, scoped_intakes AS (` : "WITH scoped_intakes AS (";
  const unsettled = options.unsettledOnly === true ? `\n    AND NOT ${PAYMENT_SETTLEMENT_VERIFIED_SQL}` : "";
  return `${head}
  SELECT intake.id, intake.store_id, intake.customer_id, intake.intake_no,
    COALESCE(intake.customer_name_snapshot, customer.name) AS customer_name,
    intake.customer_phone_snapshot AS customer_phone,
    intake.created_at, intake.intake_state,
    (price.snapshot->'intake'->>6)::bigint AS total_won,
    (price.snapshot->'intake'->>7)::boolean AS pricing_complete,
    (price.snapshot->'intake'->>8)::boolean AS pricing_has_starting_price,
    intake.payment_state AS legacy_payment_state
  FROM laundry_intakes intake
  JOIN customers customer ON customer.id = intake.customer_id AND customer.store_id = intake.store_id
  CROSS JOIN LATERAL (SELECT native_intake_price_snapshot(intake.store_id,intake.id) AS snapshot) price
  WHERE intake.store_id = $1::uuid
    AND intake.intake_state IN ('CONFIRMED', 'CANCELLED')
    AND ($2::uuid IS NULL OR intake.id = $2::uuid)${intakeCustomer}${unsettled}
    AND ${PAYMENT_READ_SEARCH_PREDICATE}
), ${paymentValidAllocationsCte(allocationCustomer)}, intake_facts AS (
  SELECT intake.id AS intake_id, intake.intake_no, intake.customer_id,
    intake.customer_name, intake.customer_phone, intake.created_at,
    intake.intake_state, intake.total_won::text, intake.pricing_complete,
    intake.pricing_has_starting_price, intake.legacy_payment_state,
    native_no_charge_current_confirmation(intake.store_id,intake.id) IS NOT NULL AS no_charge_confirmed,
    (intake.legacy_payment_state = 'UNPAID'
      AND intake.intake_no ~ ('^LC-[0-9]{8}-' || upper(left(intake.id::text, 8)) || '$')
      AND NOT EXISTS (SELECT 1 FROM native_payment_reflection_holds hold
        WHERE hold.store_id = intake.store_id AND hold.intake_id = intake.id
          AND NOT EXISTS (SELECT 1 FROM native_payment_reflection_hold_resolutions resolution
            WHERE resolution.store_id = hold.store_id AND resolution.hold_id = hold.id))) AS native_ledger_candidate,
    facts.payment_count, facts.reversal_count, facts.received_won,
    facts.cancelled_won, facts.refunded_won, facts.pricing_snapshot_changed, facts.ledger_revision
  FROM scoped_intakes intake
  CROSS JOIN LATERAL (
    SELECT
      COUNT(*)::text AS ledger_revision,
      COUNT(DISTINCT allocation.payment_id) FILTER (WHERE allocation.operation_kind = 'PAYMENT')::integer AS payment_count,
      COUNT(DISTINCT allocation.payment_id) FILTER (WHERE allocation.operation_kind <> 'PAYMENT')::integer AS reversal_count,
      COALESCE(SUM(allocation.amount_won) FILTER (WHERE allocation.operation_kind = 'PAYMENT'), 0)::text AS received_won,
      COALESCE(SUM(allocation.amount_won) FILTER (WHERE allocation.operation_kind = 'CANCELLATION'), 0)::text AS cancelled_won,
      COALESCE(SUM(allocation.amount_won) FILTER (WHERE allocation.operation_kind = 'REFUND'), 0)::text AS refunded_won,
      COALESCE(BOOL_OR(allocation.operation_kind = 'PAYMENT'
        AND NOT native_intake_addition_price_is_current(intake.store_id,intake.id,
          allocation.price_fingerprint_snapshot,allocation.charge_total_snapshot_won)), false) AS pricing_snapshot_changed
    FROM valid_allocations allocation
    WHERE allocation.intake_id = intake.id AND allocation.customer_id = intake.customer_id
  ) facts
)`;
}

/** Shared by the write and handoff paths; its text must not drift (sha256 test). */
export const PAYMENT_READ_CTES = paymentReadCtes();

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export function paymentIntakeSummary(row: PaymentIntakeRow): PaymentIntakeSummary {
  const facts = {
    intakeId: row.intake_id,
    intakeNo: row.intake_no,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerPhoneMasked: maskCustomerPhone(row.customer_phone),
    createdAt: iso(row.created_at),
    intakeState: row.intake_state,
    totalWon: row.total_won,
    pricingComplete: row.pricing_complete,
    pricingHasStartingPrice: row.pricing_has_starting_price,
    legacyPaymentState: row.legacy_payment_state,
    paymentCount: row.payment_count,
    reversalCount: row.reversal_count,
    receivedWon: row.received_won,
    cancelledWon: row.cancelled_won,
    refundedWon: row.refunded_won,
    pricingSnapshotChanged: row.pricing_snapshot_changed,
    noChargeConfirmed: row.no_charge_confirmed === true,
  };
  // a Counter-created, unlabelled, unheld intake (native_ledger_candidate) is
  // native-ledger-only only when it was created after the store's switch instant (COUNTER_NATIVE_LEDGER_FROM, a server
  // runtime setting). Without a usable setting no intake is, and every read is as before.
  const nativeLedgerOnly = row.native_ledger_candidate === true && createdAfterNativeLedgerSwitch(row.created_at);
  return { ...facts, ...derivePaymentReadFacts(facts, { nativeLedgerOnly }) };
}

/**
 * Caller owns the read snapshot or store write lock. Legacy operational schemas
 * remain usable without creating a ledger or inventing native payment facts.
 */
export async function readPaymentHandoffSummaries(
  executor: QueryExecutor,
  storeId: string,
  intakeIds: readonly string[],
): Promise<Map<string, PaymentHandoffSummary> | null> {
  return (await readPaymentListFacts(executor, storeId, intakeIds))?.summaries ?? null;
}

/**
 * 흐름 8차 PR B (결정 1, 설계 ): the handoff summaries above plus, from the very same rows, the
 * display-only receivableDisplay result per intake ('미수 N원 / 받음 완료 / 금액 미정 / 참고 …'). One read, no new query
 * text, no write; the handoff summary contract is unchanged and the receivable word never feeds a payment decision.
 */
export async function readPaymentListFacts(
  executor: QueryExecutor,
  storeId: string,
  intakeIds: readonly string[],
): Promise<{ summaries: Map<string, PaymentHandoffSummary>; receivables: Map<string, ReceivableDisplay> } | null> {
  if (intakeIds.length === 0) return { summaries: new Map(), receivables: new Map() };
  const readiness = await executor.query<{ ready: boolean }>(`SELECT
    to_regclass('public.native_payment_headers') IS NOT NULL
    AND to_regclass('public.native_payment_tenders') IS NOT NULL
    AND to_regclass('public.native_payment_allocations') IS NOT NULL
    AND to_regprocedure('native_intake_addition_price_is_current(uuid,uuid,text,bigint)') IS NOT NULL
    AS ready`);
  if (!readiness.rows[0]?.ready) return null;
  const result = await executor.query<PaymentIntakeRow>(`${PAYMENT_READ_CTES}
    SELECT * FROM intake_facts WHERE intake_id=ANY($6::uuid[]) ORDER BY intake_id`,
  [storeId, null, "", "", null, [...new Set(intakeIds)]]);
  const summaries = new Map<string, PaymentHandoffSummary>();
  const receivables = new Map<string, ReceivableDisplay>();
  for (const row of result.rows) {
    const summary = paymentIntakeSummary(row);
    const parsed = paymentHandoffSummarySchema.safeParse({
      ...summary, scope: "COUNTER_NATIVE", readOnly: true,
      ledgerRevision: row.ledger_revision,
    });
    if (!parsed.success) {
      throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
    }
    summaries.set(parsed.data.intakeId, parsed.data);
    receivables.set(parsed.data.intakeId, receivableDisplay(summary));
  }
  return { summaries, receivables };
}

/**
 * 흐름 8차 PR B 2부 (결정 1, 설계 ): each listed customer's display-only '미수 합계'
 * (receivableTotalWon over that customer's confirmed and cancelled intakes) — the same value the customer band shows.
 * One read for the whole page, scoped to exactly these customers in this store. Every requested customer is in the
 * map ("0" when nothing is owed). Null means the ledger is not ready in this schema; nothing is invented. The caller
 * owns the read snapshot and store ID; nothing is written.
 */
export async function readCustomerReceivableTotals(
  executor: QueryExecutor,
  storeId: string,
  customerIds: readonly string[],
): Promise<Map<string, string> | null> {
  const ids = [...new Set(customerIds)];
  if (ids.length === 0) return new Map();
  const readiness = await executor.query<{ ready: boolean }>(`SELECT
    to_regclass('public.native_payment_headers') IS NOT NULL
    AND to_regclass('public.native_payment_tenders') IS NOT NULL
    AND to_regclass('public.native_payment_allocations') IS NOT NULL
    AND to_regprocedure('native_intake_addition_price_is_current(uuid,uuid,text,bigint)') IS NOT NULL
    AS ready`);
  if (!readiness.rows[0]?.ready) return null;
  const result = await executor.query<PaymentIntakeRow>(`${paymentReadCtes({ customerIdsParameter: 6 })}
    SELECT * FROM intake_facts ORDER BY customer_id, intake_id`,
  [storeId, null, "", "", null, ids]);
  const byCustomer = new Map<string, PaymentIntakeSummary[]>(ids.map((id) => [id, []]));
  for (const row of result.rows) {
    const summary = paymentIntakeSummary(row);
    const parsed = paymentIntakeSummarySchema.safeParse(summary);
    if (!parsed.success) throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
    // The scoped read can only return requested customers; anything else is a contract break, not a row to show.
    const list = byCustomer.get(parsed.data.customerId);
    if (!list) throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
    list.push(parsed.data);
  }
  return new Map([...byCustomer].map(([id, items]) => [id, receivableTotalWon(items)]));
}

/**
 * UI1-07: the existing summary fields for one exact customer, over the same rows
 * as PaymentService.list({ view: "ATTENTION", customerId }). No new aggregate,
 * no handoff split (G-V2C). Caller owns the read-only snapshot and store ID.
 * Null means the ledger is not ready in this schema; nothing is invented.
 */
export async function readCustomerPaymentSummary(
  executor: QueryExecutor,
  storeId: string,
  customerId: string,
): Promise<(PaymentLedgerSummary & { outstandingIntakeCount: number }) | null> {
  const readiness = await executor.query<{ ready: boolean }>(`SELECT
    to_regclass('public.native_payment_headers') IS NOT NULL
    AND to_regclass('public.native_payment_tenders') IS NOT NULL
    AND to_regclass('public.native_payment_allocations') IS NOT NULL
    AND to_regprocedure('native_intake_addition_price_is_current(uuid,uuid,text,bigint)') IS NOT NULL
    AS ready`);
  if (!readiness.rows[0]?.ready) return null;
  const result = await executor.query<PaymentIntakeRow>(`${paymentReadCtes({ customerParameter: 6 })}
    SELECT * FROM intake_facts WHERE customer_id = $6::uuid ORDER BY created_at ASC, intake_id ASC`,
  [storeId, null, "", "", null, customerId]);
  const intakes = result.rows.map(paymentIntakeSummary);
  const attention = intakes.filter((item) => item.needsAttention);
  const parsed = paymentLedgerSummarySchema.safeParse(summarizePaymentIntakes(attention));
  if (!parsed.success) {
    throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
  }
  return { ...parsed.data, outstandingIntakeCount: countOutstandingIntakes(intakes) };
}

function parameters(storeId: string, intakeId: string | null, query: string): unknown[] {
  const normalizedPhone = normalizeCustomerFullPhone(query);
  const fullPhone = /^[0-9+()\-\s]+$/.test(query) && (normalizedPhone?.length ?? 0) >= 8
    ? normalizedPhone : null;
  const literal = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  return [storeId, intakeId, query, literal, fullPhone];
}

type PaymentListPeriodSql = { join: string; where: string[]; order: string; values: unknown[] };

/**
 * UI2-16 explicit period/order for list reads only. Null (no dateBasis) keeps the
 * original statement text unchanged. Calendar days use the store's own timezone
 * from the server-side store row ($1), never a caller-supplied store or zone.
 */
function paymentListPeriodSql(input: PaymentLedgerSearch, firstParameter: number): PaymentListPeriodSql | null {
  if (input.dateBasis === undefined) return null;
  const values: unknown[] = input.dateFrom !== undefined && input.dateTo !== undefined ? [input.dateFrom, input.dateTo] : [];
  const zone = "(SELECT store.timezone FROM stores store WHERE store.id = $1::uuid)::text";
  // Add a calendar day before conversion, not 24 UTC hours (DST-safe).
  const within = (column: string) => values.length === 0 ? null
    : `${column} >= ($${firstParameter}::date::timestamp AT TIME ZONE ${zone})`
      + ` AND ${column} < (($${firstParameter + 1}::date + 1)::timestamp AT TIME ZONE ${zone})`;
  const direction = input.order === "NEWEST_FIRST" ? "DESC" : "ASC";
  if (input.dateBasis === "INTAKE_CREATED") {
    const range = within("facts.created_at");
    return { join: "", where: range ? [range] : [], order: `facts.created_at ${direction}, facts.intake_id ${direction}`, values };
  }
  // Transaction time is the ledger header's occurred_at. An intake is in range
  // when any of its own valid allocations happened in range; it sorts by the
  // latest such time. Amounts stay the intake's complete recorded facts.
  const range = within("header.occurred_at");
  return {
    join: ` CROSS JOIN LATERAL (
               SELECT MAX(header.occurred_at) AS occurred_at
               FROM valid_allocations allocation
               JOIN native_payment_headers header
                 ON header.id = allocation.payment_id AND header.store_id = allocation.store_id
                 AND header.customer_id = allocation.customer_id
               WHERE allocation.intake_id = facts.intake_id AND allocation.customer_id = facts.customer_id${range ? `
                 AND ${range}` : ""}
             ) period`,
    where: range ? ["period.occurred_at IS NOT NULL"] : [],
    order: `period.occurred_at ${direction} NULLS LAST, facts.created_at ${direction}, facts.intake_id ${direction}`,
    values,
  };
}

/**
 * item 1 (D7) 결제 내역: the intake has a valid allocation of its own, which is exactly
 * paymentCount > 0 || reversalCount > 0 of its derived facts (the old client filter). Over `facts` with valid_allocations
 * in the WITH list.
 */
const RECORDED_ONLY_PREDICATE = `EXISTS (SELECT 1 FROM valid_allocations recorded
               WHERE recorded.intake_id = facts.intake_id AND recorded.customer_id = facts.customer_id)`;

const DEFAULT_LIST_ORDER = "facts.created_at ASC, facts.intake_id ASC";
const CURSOR_INSTANT = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * D7: the price-free condition of a whole-store list read: exactly the intakes scoped_intakes admits (store $1, confirmed
 * or cancelled, $2, the shared search predicate over $3-$5) as condition_intakes(intake_id, customer_id, created_at),
 * and the same valid_allocations, so paymentListPeriodSql and RECORDED_ONLY_PREDICATE apply unchanged over `facts`. No
 * price snapshot, fingerprint or no-charge function is called. With `verified`, each row also says whether its settled
 * mark verifies (settled_verified, payment-settlement-sql.ts PAYMENT_SETTLEMENT_VERIFIED_SQL).
 */
function paymentListConditionCtes(verified = false): string {
  return `WITH ${verified ? `${PAYMENT_SETTLEMENT_DIGEST_CTE}, ` : ""}condition_intakes AS (
  SELECT intake.id AS intake_id, intake.customer_id, intake.created_at${verified ? `,
    ${PAYMENT_SETTLEMENT_VERIFIED_SQL} AS settled_verified` : ""}
  FROM laundry_intakes intake
  JOIN customers customer ON customer.id = intake.customer_id AND customer.store_id = intake.store_id
  WHERE intake.store_id = $1::uuid
    AND intake.intake_state IN ('CONFIRMED', 'CANCELLED')
    AND ($2::uuid IS NULL OR intake.id = $2::uuid)
    AND ${PAYMENT_READ_SEARCH_PREDICATE}
), ${paymentValidAllocationsCte("")}`;
}

/**
 * D7: the sha256 of the canonical parsed condition a page was read under (view, trimmed query, basis, range, order,
 * 결제 내역 filter). A cursor from any other condition is refused; it is a consistency check, not a signature.
 */
export function paymentListConditionDigest(input: PaymentLedgerSearch): string {
  return createHash("sha256").update(JSON.stringify(["payment-list-condition-v1", input.view, input.query,
    input.dateBasis ?? null, input.dateFrom ?? null, input.dateTo ?? null, input.order ?? null,
    input.recordedOnly === true]), "utf8").digest("hex");
}

/**
 * D7: the rows after the cursor in the list order, compared in SQL on PostgreSQL's exact instants. PAYMENT_OCCURRED sorts
 * NULLS LAST in both directions: from a row with a transaction time every later row with one compares by the keys and
 * every row without one follows; from a row without one only rows without one follow, by (created_at, id).
 */
function paymentListKeyset(input: PaymentLedgerSearch, cursor: PaymentListCursor, first: number): { sql: string; values: unknown[] } {
  const after = input.order === "NEWEST_FIRST" ? "<" : ">";
  const created = `$${first}::timestamptz`;
  const id = `$${first + 1}::uuid`;
  const values: unknown[] = [cursor.keys.createdAt, cursor.keys.intakeId];
  if (input.dateBasis !== "PAYMENT_OCCURRED") return { sql: `(facts.created_at, facts.intake_id) ${after} (${created}, ${id})`, values };
  if (cursor.nullPart) {
    return { sql: `(period.occurred_at IS NULL AND (facts.created_at, facts.intake_id) ${after} (${created}, ${id}))`, values };
  }
  return {
    sql: `(period.occurred_at IS NULL OR (period.occurred_at, facts.created_at, facts.intake_id) ${after} ($${first + 2}::timestamptz, ${created}, ${id}))`,
    values: [...values, cursor.keys.occurredAt],
  };
}

/**
 * D7: the whole-condition summary from the derived unsettled part and the price-free aggregate of the verified-settled
 * part. A verified-settled intake is SETTLED or NO_CHARGE: it adds itself to the count and its recorded money to the
 * money totals, and nothing to the attention, unrecorded, price-review, reference-outstanding or receivable figures
 * (receivableDisplay gives it PAID with no amount; its reference balance is 0).
 */
function withSettledAggregate(
  unsettled: PaymentLedgerSummary,
  settled: { intake_count: number; received_won: string; reversed_won: string },
): PaymentLedgerSummary {
  const received = BigInt(settled.received_won);
  const reversed = BigInt(settled.reversed_won);
  return {
    ...unsettled,
    intakeCount: unsettled.intakeCount + Number(settled.intake_count),
    receivedWon: (BigInt(unsettled.receivedWon) + received).toString(),
    reversedWon: (BigInt(unsettled.reversedWon) + reversed).toString(),
    netRecordedWon: (BigInt(unsettled.netRecordedWon) + received - reversed).toString(),
  };
}

function countOutstandingIntakes(items: readonly PaymentIntakeSummary[]): number {
  return items.filter((item) => receivableDisplay(item).kind === "OUTSTANDING").length;
}

function dayReceivables(items: readonly PaymentIntakeSummary[]): NonNullable<TodayReceivedResponse["newReceivables"]> {
  return { intakeCount: countOutstandingIntakes(items),
    totalWon: receivableTotalWon(items) };
}

export class PaymentLedgerReader {
  constructor(private readonly database: LaundryDatabase) {}

  /**
   * The store exists and the ledger tables do. settlementMarks: this schema has the e2-0014 marks table; without it (an
   * unmigrated device) every read keeps its old statement exactly.
   */
  private async assertReady(storeId: string, db: QueryExecutor = this.database): Promise<{ settlementMarks: boolean }> {
    const result = await db.query<{
      store_exists: boolean; header_table: string | null; tender_table: string | null; allocation_table: string | null;
      settlement_marks: boolean;
    }>(
      `SELECT EXISTS(SELECT 1 FROM stores WHERE id = $1::uuid) AS store_exists,
        to_regclass('public.native_payment_headers')::text AS header_table,
        to_regclass('public.native_payment_tenders')::text AS tender_table,
        to_regclass('public.native_payment_allocations')::text AS allocation_table,
        to_regclass('public.native_payment_settlement_marks') IS NOT NULL AS settlement_marks`,
      [storeId],
    );
    if (!result.rows[0]?.store_exists) {
      throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
    }
    if (!result.rows[0].header_table || !result.rows[0].tender_table || !result.rows[0].allocation_table) {
      throw new IntakeServiceError("PAYMENT_LEDGER_NOT_READY", "결제 원장 조회 준비가 필요합니다.", 503);
    }
    return { settlementMarks: result.rows[0].settlement_marks === true };
  }

  /**
   * The complete, unpaged list: the attention queue, one customer's list, and the internal day reads (getTodayReceived,
   * getDayClose). The whole-store HTTP view ALL is listPage instead; a cursor is never read here.
   */
  async list(storeId: string, search: PaymentLedgerSearch): Promise<PaymentLedgerListResponse> {
    const input = paymentLedgerSearchSchema.parse(search);
    if (input.cursor !== undefined) {
      throw new IntakeServiceError("PAYMENT_LIST_CURSOR_INVALID", "목록 위치가 올바르지 않습니다. 처음부터 다시 조회해 주세요.", 400);
    }
    const { settlementMarks } = await this.assertReady(storeId);
    return this.readList(this.database, storeId, input, settlementMarks);
  }

  private readSummary<T>(
    storeId: string, work: (tx: QueryExecutor, ready: { settlementMarks: boolean }) => Promise<T>,
  ): Promise<T> {
    return this.database.transaction(async (tx) => {
      await tx.query("SET TRANSACTION READ ONLY");
      await tx.query("SET LOCAL statement_timeout = '5s'");
      const ready = await this.assertReady(storeId, tx);
      return work(tx, ready);
    });
  }

  /** settlementMarks is read only by the store ATTENTION view; every other view keeps its statement either way. */
  private async readList(
    db: QueryExecutor, storeId: string, input: PaymentLedgerSearch, settlementMarks = false,
  ): Promise<PaymentLedgerListResponse> {
    let rows: PaymentIntakeRow[];
    let customerScope: PaymentCustomerScope | null = null;
    // D7 결제 내역: the server filter (absent, every statement below is exactly as before).
    const recorded = input.recordedOnly === true ? [RECORDED_ONLY_PREDICATE] : [];
    if (input.customerId !== undefined) {
      const period = paymentListPeriodSql(input, 7);
      const scopedFacts = period === null && recorded.length === 0
        ? `SELECT jsonb_agg(to_jsonb(facts) ORDER BY facts.created_at ASC, facts.intake_id ASC)
             FROM intake_facts facts WHERE facts.customer_id = customer.id`
        : `SELECT jsonb_agg(to_jsonb(facts) ORDER BY ${period?.order ?? DEFAULT_LIST_ORDER})
             FROM intake_facts facts${period?.join ?? ""}
             WHERE ${["facts.customer_id = customer.id", ...(period?.where ?? []), ...recorded].join(" AND ")}`;
      // Keep current master identity, membership and money facts in the same
      // statement snapshot. An existing customer with no eligible intakes is
      // distinct from an unknown/cross-store customer. Query text only narrows
      // this exact ID; a renamed customer never becomes a name-search scope.
      const result = await db.query<CustomerScopedListRow>(
        `${PAYMENT_READ_CTES}
         SELECT customer.id AS scope_customer_id,
           customer.name AS scope_customer_name,
           customer.phone_normalized AS scope_customer_phone,
           COALESCE((
             ${scopedFacts}
           ), '[]'::jsonb) AS intake_rows
         FROM customers customer
         WHERE customer.store_id = $1::uuid AND customer.id = $6::uuid`,
        [...parameters(storeId, null, input.query), input.customerId, ...(period?.values ?? [])],
      );
      const row = result.rows[0];
      if (!row) throw new IntakeServiceError("CUSTOMER_NOT_FOUND", "고객을 찾을 수 없습니다.", 404);
      customerScope = {
        id: row.scope_customer_id,
        name: row.scope_customer_name,
        phoneMasked: maskCustomerPhone(row.scope_customer_phone),
      };
      rows = row.intake_rows;
    } else {
      const period = paymentListPeriodSql(input, 6);
      // D1: the store's attention queue prices only the intakes without a verified settled
      // mark; every intake it reads is derived exactly as before, and the period, order and basis apply unchanged. A
      // verified settled intake never needs attention (payment-settlement-marks.ts), so the list and its summary are
      // the same as the old statement's. Without the marks table the old statement runs exactly.
      const ctes = input.view === "ATTENTION" && settlementMarks ? paymentReadCtes({ unsettledOnly: true }) : PAYMENT_READ_CTES;
      const where = [...(period?.where ?? []), ...recorded];
      const result = await db.query<PaymentIntakeRow>(
        period === null && where.length === 0
          ? `${ctes}
         SELECT * FROM intake_facts ORDER BY created_at ASC, intake_id ASC`
          : `${ctes}
         SELECT facts.* FROM intake_facts facts${period?.join ?? ""}${where.length ? `
         WHERE ${where.join(" AND ")}` : ""}
         ORDER BY ${period?.order ?? DEFAULT_LIST_ORDER}`,
        [...parameters(storeId, null, input.query), ...(period?.values ?? [])],
      );
      rows = result.rows;
    }
    // The server computes attention over the complete result. There is no hidden
    // date cutoff, LIMIT, or client-side recent-page substitute for this queue;
    // a period applies only when the caller explicitly sends one (UI2-16). The
    // attention queue reads only possibly unsettled intakes (D1); the whole-store
    // view ALL over HTTP is listPage's 100-row pages with a whole-condition summary (D7).
    const allItems = rows.map(paymentIntakeSummary);
    const items = input.view === "ATTENTION" ? allItems.filter((item) => item.needsAttention) : allItems;
    const response = paymentLedgerListResponseSchema.safeParse({
      scope: "COUNTER_NATIVE", readOnly: true, view: input.view,
      customerScope, items, summary: summarizePaymentIntakes(items),
      ...(input.recordedOnly === true ? { recordedOnly: true } : {}),
    });
    if (!response.success) {
      throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
    }
    return response.data;
  }

  /**
   * item 1 (D7): the whole-store 전체 접수 / 결제 내역 list (view ALL, no customer) as server pages of
   * PAYMENT_LIST_PAGE_SIZE rows in the list order, in one REPEATABLE READ READ ONLY transaction (one snapshot, no write).
   * - Page keys: the price-free condition (the shared search predicate, the period and the 결제 내역 filter), keyset
   *   after the cursor, one row more than a page.
   * - Page 1 (no cursor) also computes the whole-condition summary: the unsettled part of the condition derived in full
   *   (paymentReadCtes unsettledOnly), plus a price-free aggregate of its verified-settled part (count and recorded
   *   money over the same valid_allocations joins, each intake's complete facts, not only in-range ones). Page rows that
   *   the unsettled part already derived are reused.
   * - A later page derives at most its own rows and carries no summary or total.
   * Every returned row is derived from the ledger exactly as the old statement derives it.
   */
  async listPage(storeId: string, search: PaymentLedgerSearch): Promise<PaymentLedgerListResponse | PaymentLedgerListMoreResponse> {
    const input = paymentLedgerSearchSchema.parse(search);
    if (!isPagedPaymentListSearch(input)) {
      throw new IntakeServiceError("PAYMENT_LIST_NOT_PAGED", "이 목록은 나눠 읽지 않습니다.", 400);
    }
    const conditionDigest = paymentListConditionDigest(input);
    const occurredBasis = input.dateBasis === "PAYMENT_OCCURRED";
    const cursor = input.cursor === undefined ? null : decodePaymentListCursor(input.cursor);
    if (cursor && (cursor.conditionDigest !== conditionDigest || occurredBasis !== (cursor.keys.occurredAt !== undefined))) {
      throw new IntakeServiceError("PAYMENT_LIST_CURSOR_MISMATCH", "조회 조건이 바뀌었습니다. 처음부터 다시 조회해 주세요.", 400);
    }
    return this.database.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const { settlementMarks } = await this.assertReady(storeId, tx);
      const period = paymentListPeriodSql(input, 6);
      const conditionValues = [...parameters(storeId, null, input.query), ...(period?.values ?? [])];
      const where = [...(period?.where ?? []), ...(input.recordedOnly === true ? [RECORDED_ONLY_PREDICATE] : [])];
      const keyset = cursor ? paymentListKeyset(input, cursor, conditionValues.length + 1) : null;
      const keyWhere = [...where, ...(keyset ? [keyset.sql] : [])];
      const keys = (await tx.query<{ intake_id: string; cursor_created_at: string; cursor_occurred_at?: string | null }>(
        `${paymentListConditionCtes()}
         SELECT facts.intake_id::text AS intake_id, ${CURSOR_INSTANT("facts.created_at")} AS cursor_created_at${occurredBasis ? `,
           ${CURSOR_INSTANT("period.occurred_at")} AS cursor_occurred_at` : ""}
         FROM condition_intakes facts${period?.join ?? ""}${keyWhere.length ? `
         WHERE ${keyWhere.join(" AND ")}` : ""}
         ORDER BY ${period?.order ?? DEFAULT_LIST_ORDER}
         LIMIT ${PAYMENT_LIST_PAGE_SIZE + 1}`,
        [...conditionValues, ...(keyset?.values ?? [])],
      )).rows;
      const pageKeys = keys.slice(0, PAYMENT_LIST_PAGE_SIZE);
      const derived = new Map<string, PaymentIntakeRow>();
      let summary: PaymentLedgerSummary | null = null;
      if (!cursor) {
        const filter = where.length ? `
         WHERE ${where.join(" AND ")}` : "";
        const unsettled = (await tx.query<PaymentIntakeRow>(
          `${settlementMarks ? paymentReadCtes({ unsettledOnly: true }) : PAYMENT_READ_CTES}
         SELECT facts.* FROM intake_facts facts${period?.join ?? ""}${filter}`,
          conditionValues,
        )).rows;
        for (const row of unsettled) derived.set(row.intake_id, row);
        summary = summarizePaymentIntakes(unsettled.map(paymentIntakeSummary));
        if (settlementMarks) {
          const settled = (await tx.query<{ intake_count: number; received_won: string; reversed_won: string }>(
            `${paymentListConditionCtes(true)}
         SELECT count(*)::integer AS intake_count,
           COALESCE(SUM(money.received_won), 0)::text AS received_won,
           COALESCE(SUM(money.reversed_won), 0)::text AS reversed_won
         FROM condition_intakes facts${period?.join ?? ""}
         CROSS JOIN LATERAL (
           SELECT COALESCE(SUM(allocation.amount_won) FILTER (WHERE allocation.operation_kind = 'PAYMENT'), 0) AS received_won,
             COALESCE(SUM(allocation.amount_won) FILTER (WHERE allocation.operation_kind = 'CANCELLATION'), 0)
               + COALESCE(SUM(allocation.amount_won) FILTER (WHERE allocation.operation_kind = 'REFUND'), 0) AS reversed_won
           FROM valid_allocations allocation
           WHERE allocation.intake_id = facts.intake_id AND allocation.customer_id = facts.customer_id
         ) money
         WHERE ${["facts.settled_verified", ...where].join(" AND ")}`,
            conditionValues,
          )).rows[0];
          if (!settled) throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
          summary = withSettledAggregate(summary, settled);
        }
      }
      const missing = pageKeys.map((row) => row.intake_id).filter((id) => !derived.has(id));
      if (missing.length > 0) {
        const rows = (await tx.query<PaymentIntakeRow>(`${paymentReadCtes({ intakeIdsParameter: 6 })}
         SELECT * FROM intake_facts`, [storeId, null, "", "", null, missing])).rows;
        for (const row of rows) derived.set(row.intake_id, row);
      }
      const items = pageKeys.map((key) => {
        const row = derived.get(key.intake_id);
        if (!row) throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
        return paymentIntakeSummary(row);
      });
      const last = pageKeys.at(-1);
      const nextCursor = keys.length > PAYMENT_LIST_PAGE_SIZE && last ? encodePaymentListCursor({
        v: 1, conditionDigest, nullPart: occurredBasis && (last.cursor_occurred_at ?? null) === null,
        keys: { ...(occurredBasis ? { occurredAt: last.cursor_occurred_at ?? null } : {}),
          createdAt: last.cursor_created_at, intakeId: last.intake_id },
      }) : null;
      const common = { scope: "COUNTER_NATIVE", readOnly: true, view: "ALL", customerScope: null, items,
        ...(input.recordedOnly === true ? { recordedOnly: true } : {}) };
      const response = summary === null
        ? paymentLedgerListMoreResponseSchema.safeParse({ ...common, page: { size: PAYMENT_LIST_PAGE_SIZE, nextCursor } })
        : paymentLedgerListResponseSchema.safeParse({ ...common, summary,
          page: { size: PAYMENT_LIST_PAGE_SIZE, nextCursor, totalIntakeCount: summary.intakeCount } });
      if (!response.success) {
        throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
      }
      return response.data;
    });
  }

  /** 결정 3 '오늘 받은 돈': today's ledger totals by kind and method, read only (payment-today-received.ts). */
  async getTodayReceived(storeId: string, now: Date): Promise<TodayReceivedResponse> {
    const ledger = await this.readSummary(storeId, (tx) => readTodayReceived(tx, storeId, now));
    // '새 미수': the same store day and the same 결제·미수 list (intake date) and display rule as the 결제·미수 screen,
    // never a second rule. If only this read fails, the ledger figures still answer and this part is null.
    let newReceivables: TodayReceivedResponse["newReceivables"] = null;
    try {
      const list = await this.readSummary(storeId, (tx) => this.readList(tx, storeId, { query: "", view: "ALL", dateBasis: "INTAKE_CREATED",
        dateFrom: ledger.businessDate, dateTo: ledger.businessDate }));
      newReceivables = dayReceivables(list.items);
    } catch (error) {
      console.error("today received new receivables unavailable", safeErrorMetadata(error));
    }
    return todayReceivedResponseSchema.parse({ ...ledger, newReceivables });
  }

  async getDayClose(storeId: string, now: Date, date?: string): Promise<DayCloseReport> {
    const selectedDay = dayCloseDateSchema.optional().parse(date);
    return this.database.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const { settlementMarks } = await this.assertReady(storeId, tx);
      const ledger = await readTodayReceived(tx, storeId, now, selectedDay);
      const { businessDate, timeZone } = ledger;
      const counts = await readDayCloseCounts(tx, storeId, businessDate, timeZone);
      // Reuse the 결제·미수 list and display rule. A past day filters the intake date; its
      // outstanding amount is measured now, so later payments and reversals are reflected.
      const list = await this.readList(tx, storeId, {
        query: "", view: "ALL", dateBasis: "INTAKE_CREATED", dateFrom: businessDate, dateTo: businessDate,
      }, settlementMarks);
      const report = dayCloseReportSchema.safeParse({ ...ledger, ...counts, newReceivables: dayReceivables(list.items) });
      if (!report.success) {
        throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
      }
      return report.data;
    });
  }

  /** +: the seven days ending on endDate in one statement, apart from the day close above. */
  async getDayCloseWeek(storeId: string, endDate: string): Promise<DayCloseWeekReport> {
    const day = dayCloseDateSchema.parse(endDate);
    const days = await readDayCloseWeek(this.database, storeId, day);
    if (days.length === 0) throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
    const week = dayCloseWeekSchema.safeParse({ scope: "COUNTER_NATIVE", readOnly: true, endDate: day, timeZone: days[0].timeZone,
      days: days.map(({ businessDate, intakeCount, releaseCount, releaseLeadDays, netWon }) =>
        ({ businessDate, intakeCount, releaseCount, releaseLeadDays, netWon })) });
    if (!week.success) {
      throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "일 마감 7일 자료를 확인해야 합니다.", 503);
    }
    return week.data;
  }

  /**
   * '돈·연동' 점단가·객단가: the 7 or 30 store days ending today in one read-only
   * statement. A body that does not match the contract answers 503 rather than another figure.
   */
  async getTodayUnitPrices(storeId: string, now: Date, range: TodayUnitPriceRange): Promise<TodayUnitPriceResponse> {
    await this.assertReady(storeId);
    const days = await readTodayUnitPrices(this.database, storeId, now, range);
    if (days.length === 0) throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
    const report = todayUnitPriceResponseSchema.safeParse({ scope: "COUNTER_NATIVE", readOnly: true,
      endDate: days[days.length - 1].businessDate, timeZone: days[0].timeZone, readAt: now.toISOString(),
      days: days.map(({ businessDate, receivedWon, itemCount, payingCustomerCount }) =>
        ({ businessDate, receivedWon, itemCount, payingCustomerCount })) });
    if (!report.success) throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "점단가·객단가 자료를 확인해야 합니다.", 503);
    return report.data;
  }

  /**
   * 매출 분석 (definition: src/domain/store-sales-analysis.ts): the chosen period and the same number of days
   * right before it, and the period's most counted items, in one READ ONLY transaction. The period is taken from the
   * store's own calendar day; a custom range must end by today and span at most SALES_ANALYSIS_MAX_DAYS days.
   * A body that does not match the contract answers 503 rather than another figure.
   */
  async getStoreSalesAnalysis(storeId: string, now: Date, request: { period: SalesPeriodKind; from?: string; to?: string }): Promise<SalesAnalysisResponse> {
    return this.readSummary(storeId, async (tx) => {
      const store = await readStoreToday(tx, storeId, now);
      if (!store) throw new IntakeServiceError("STORE_NOT_FOUND", "매장을 찾을 수 없습니다.", 404);
      const period = request.period === "CUSTOM"
        ? customSalesPeriod(request.from ?? "", request.to ?? "", store.today)
        : salesPeriod(request.period, store.today);
      if (!period) {
        throw new IntakeServiceError("INVALID_INPUT", `기간은 오늘까지, 최대 ${SALES_ANALYSIS_MAX_DAYS}일까지 고를 수 있습니다.`, 400);
      }
      const previous = previousSalesPeriod(period);
      const days = await readStoreSalesDays(tx, storeId, previous.from, period.to);
      const topItems = await readStoreSalesTopItems(tx, storeId, period.from, period.to);
      const half = days.length / 2;
      const report = salesAnalysisResponseSchema.safeParse({ scope: "COUNTER_NATIVE", readOnly: true, period: request.period,
        from: period.from, to: period.to, today: store.today, timeZone: store.timeZone, readAt: now.toISOString(),
        days: days.slice(half), previousDays: days.slice(0, half), topItems });
      if (!report.success) throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "매출 분석 자료를 확인해야 합니다.", 503);
      return report.data;
    });
  }

  async getAttentionSummary(storeId: string): Promise<PaymentAttentionSummaryResponse> {
    // Reuse the exact unbounded ATTENTION list calculation. Only aggregate,
    // PII-free facts cross this endpoint; physical work queries are independent.
    // item 1 (D1): that calculation prices only the intakes
    // without a verified settled mark; the summary is the same as before.
    const list = await this.readSummary(storeId, (tx, { settlementMarks }) =>
      this.readList(tx, storeId, { query: "", view: "ATTENTION" }, settlementMarks));
    return paymentAttentionSummaryResponseSchema.parse({
      scope: "COUNTER_NATIVE", readOnly: true, summary: list.summary,
    });
  }

  async getDetail(storeId: string, intakeId: string): Promise<PaymentLedgerDetailResponse> {
    return this.readDetail(storeId, intakeId);
  }

  protected async readDetail(
    storeId: string, intakeId: string, extension?: PaymentLedgerDetailExtension,
  ): Promise<PaymentLedgerDetailResponse> {
    await this.assertReady(storeId);
    // Summary, header facts, tenders and every allocation of each whole payment
    // are read in ONE SQL statement, hence one PostgreSQL statement snapshot.
    const result = await this.database.query<DetailRow>(
      `${PAYMENT_READ_CTES}
       SELECT facts.*, COALESCE((
         SELECT jsonb_agg(entry.value ORDER BY entry.occurred_at, entry.recorded_at, entry.id)
         FROM (
           SELECT header.id, header.occurred_at, header.recorded_at, jsonb_build_object(
             'paymentId', header.id, 'operationKind', header.operation_kind,
             'amountWon', header.amount_won::text,
             'allocatedToThisIntakeWon', (
               SELECT SUM(own.amount_won)::text FROM valid_allocations own
               WHERE own.payment_id = header.id AND own.intake_id = facts.intake_id
             ),
             'originalPaymentId', header.original_payment_id,
             'occurredAt', header.occurred_at, 'recordedAt', header.recorded_at,
             'reason', header.reason, 'actorRole', header.actor_role,
             ${extension?.entryFieldsSql ?? ""}
             'tenders', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                 'tenderId', tender.id, 'method', tender.method,
                 'amountWon', tender.amount_won::text, 'originalTenderId', tender.original_tender_id
               ) ORDER BY tender.id)
               FROM native_payment_tenders tender
               WHERE tender.store_id = header.store_id AND tender.payment_id = header.id
             ), '[]'::jsonb),
             'allocations', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                 'allocationId', allocation.id, 'intakeId', allocation.intake_id,
                 'intakeNo', allocation.intake_no, 'amountWon', allocation.amount_won::text,
                 'intakeVersionSnapshot', allocation.intake_version_snapshot::text,
                 'chargeTotalSnapshotWon', allocation.charge_total_snapshot_won::text,
                 'originalAllocationId', allocation.original_allocation_id
               ) ORDER BY allocation.intake_id, allocation.id)
               FROM valid_allocations allocation WHERE allocation.payment_id = header.id
             ), '[]'::jsonb)
           ) AS value
           FROM native_payment_headers header
           WHERE header.store_id = $1::uuid AND header.customer_id = facts.customer_id
             AND header.provenance = 'COUNTER_NATIVE' AND header.currency = 'KRW'
             AND EXISTS (
               SELECT 1 FROM valid_allocations own
               WHERE own.payment_id = header.id AND own.intake_id = facts.intake_id
             )
         ) entry
       ), '[]'::jsonb) AS entries
       FROM intake_facts facts`,
      parameters(storeId, intakeId, ""),
    );
    const row = result.rows[0];
    if (!row) throw new IntakeServiceError("INTAKE_NOT_FOUND", "접수를 찾을 수 없습니다.", 404);
    const annotations = await extension?.read(this.database, storeId, row.entries);
    const response = paymentLedgerDetailResponseSchema.safeParse({
      scope: "COUNTER_NATIVE", readOnly: true, intake: paymentIntakeSummary(row),
      entries: row.entries.map((entry) => ({
        ...entry, ...annotations?.get(entry.paymentId),
        occurredAt: iso(entry.occurredAt), recordedAt: iso(entry.recordedAt),
      })),
    });
    if (!response.success) {
      throw new IntakeServiceError("PAYMENT_LEDGER_DATA_INVALID", "결제 원장 표시 자료를 확인해야 합니다.", 503);
    }
    return response.data;
  }
}
