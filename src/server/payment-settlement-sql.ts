// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * 결제 '확인 필요'를 미정산 접수만 계산: the SQL text
 * of the settlement marks (e2-0014 native_payment_settlement_marks) that both the payment read (payment-service.ts,
 * paymentReadCtes unsettledOnly) and the mark writer (payment-settlement-marks.ts) use. Text only, no imports, so the
 * payment read and the writer share it without importing each other. Nothing here writes.
 *
 * A mark is a basis-verified read cache of a derived fact; the ledger stays the source. A read skips the full derivation
 * of an intake only while its mark is settled, carries the current derivation digest and every verified basis column
 * still equals the current value. Anything else (no mark, a stale basis, an unsettled mark, another digest) makes the
 * intake a candidate that is derived in full, exactly as before (fail closed).
 */

/**
 * Bumped whenever the TypeScript half of the rule changes: derivePaymentReadFacts (src/domain/payment-ledger.ts) or the
 * PAYMENT_READ_CTES text. tests/backend/payment-settlement-rule-version.test.ts pins both to this value, and every mark
 * written under another value stops verifying.
 */
export const PAYMENT_SETTLEMENT_RULE_VERSION = 1;

/**
 * The derivation digest: 'r<rule version>:' and the sha256 of the ordered catalog text of schema public, so a change to
 * schema public's logic makes every mark stale until it is recomputed: a function, user trigger, view, rule or row
 * security policy added, removed or redefined (an E2 step, an overlay, a CREATE OR REPLACE of one function, an ALTER
 * FUNCTION that changes only an execution setting such as SET search_path, a trigger dropped and created again under
 * the same name, timing and function with another WHEN condition or other arguments), a trigger while it is disabled,
 * or row security switched on or off. The safe reading of a mark rests on the guard triggers writing a price operation
 * head for every payment input change, so every definition that decides what those triggers run, when they fire and
 * whether their writes happen counts. Index, table, constraint and data (DML) changes leave it
 * as it is, and so does a trigger disabled and enabled again. An E2 step or overlay that changes a payment input
 * without writing a price operation head (DML with triggers disabled) must bump PAYMENT_SETTLEMENT_RULE_VERSION (a
 * central-only change may instead be followed by the repair command, which cannot reach device marks). One line per
 * - function: name, identity arguments and the md5 of its whole definition as PostgreSQL prints it
 *   (pg_get_functiondef): arguments, return type, language, body (also a SQL-standard body, for which prosrc is
 *   empty), volatility, strictness, SECURITY DEFINER, LEAKPROOF, parallel safety, cost, rows, support function and
 *   every SET option. pg_get_functiondef refuses an aggregate, which counts by its pg_aggregate definition instead;
 * - user trigger on a public relation: relation, trigger name, its function (schema-qualified name and identity
 *   arguments), enabled state, type and the md5 of its whole definition (pg_get_triggerdef: timing, events, UPDATE OF
 *   columns, row or statement, WHEN condition, deferral, transition tables and arguments), and the md5 of that
 *   function's definition when the function lives outside schema public (a public one has its own line);
 * - view or materialized view: name and the md5 of its definition;
 * - rule on a public relation, other than a view's own _RETURN rule: relation, rule name, enabled state and the md5 of
 *   its definition (a DO INSTEAD rule can keep a write, such as a guard trigger's price operation head, from happening);
 * - row security: a public relation with ENABLE or FORCE ROW LEVEL SECURITY on, with both switches, and every policy
 *   on a public relation with the md5 of its command, permissiveness, roles and expressions.
 * Owners and privileges are not in it: they decide who may run a statement, and a write they refuse fails. Printed
 * definitions name an object outside the session's search_path with its schema, so a session whose search_path leaves
 * out public computes another digest and its marks stop verifying (fail closed). Every search_path the app uses (the
 * default, or pg_catalog, public, pg_temp in the transactions that set it) shows public the same way: the same digest.
 * There is no hand-kept list of the functions the payment read reaches: every public function counts. Internal (foreign
 * key) triggers are left out, so a copy of the same schema gives the same digest (with the same role names, should a
 * policy name a role). An uncorrelated scalar subquery, so PostgreSQL computes it once per statement.
 */
export const PAYMENT_SETTLEMENT_DIGEST_SQL = `(SELECT 'r${PAYMENT_SETTLEMENT_RULE_VERSION}:'
    || encode(sha256(convert_to(COALESCE(string_agg(catalog.entry, E'\\n' ORDER BY catalog.entry COLLATE "C"), ''), 'UTF8')), 'hex')
  FROM (
    SELECT 'f ' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ') ' || md5(CASE
        WHEN p.prokind = 'a' THEN concat_ws(' ', 'aggregate', p.proparallel, agg.aggkind, agg.aggnumdirectargs,
          agg.aggtransfn::regprocedure, agg.aggfinalfn::regprocedure, agg.aggcombinefn::regprocedure,
          agg.aggserialfn::regprocedure, agg.aggdeserialfn::regprocedure, agg.aggmtransfn::regprocedure,
          agg.aggminvtransfn::regprocedure, agg.aggmfinalfn::regprocedure, agg.aggfinalextra, agg.aggmfinalextra,
          agg.aggfinalmodify, agg.aggmfinalmodify, agg.aggsortop::regoperator, pg_catalog.format_type(agg.aggtranstype, NULL),
          agg.aggtransspace, pg_catalog.format_type(agg.aggmtranstype, NULL), agg.aggmtransspace,
          quote_nullable(agg.agginitval), quote_nullable(agg.aggminitval))
        ELSE pg_catalog.pg_get_functiondef(p.oid) END) AS entry
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      LEFT JOIN pg_catalog.pg_aggregate agg ON agg.aggfnoid = p.oid
      WHERE n.nspname = 'public'
    UNION ALL
    SELECT 't ' || c.relname || ' ' || t.tgname || ' ' || fn_namespace.nspname || '.' || fn.proname
        || '(' || pg_catalog.pg_get_function_identity_arguments(fn.oid) || ') ' || t.tgenabled::text || ' ' || t.tgtype::text
        || ' ' || md5(pg_catalog.pg_get_triggerdef(t.oid))
        || CASE WHEN fn_namespace.nspname = 'public' THEN '' ELSE ' ' || md5(pg_catalog.pg_get_functiondef(fn.oid)) END
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_proc fn ON fn.oid = t.tgfoid
      JOIN pg_catalog.pg_namespace fn_namespace ON fn_namespace.oid = fn.pronamespace
      WHERE n.nspname = 'public' AND NOT t.tgisinternal
    UNION ALL
    SELECT 'v ' || c.relname || ' ' || md5(pg_catalog.pg_get_viewdef(c.oid))
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
    UNION ALL
    SELECT 'r ' || c.relname || ' ' || r.rulename || ' ' || r.ev_enabled::text || ' ' || md5(pg_catalog.pg_get_ruledef(r.oid))
      FROM pg_catalog.pg_rewrite r
      JOIN pg_catalog.pg_class c ON c.oid = r.ev_class
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND r.rulename <> '_RETURN'
    UNION ALL
    SELECT 's ' || c.relname || ' ' || c.relrowsecurity::text || ' ' || c.relforcerowsecurity::text
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND (c.relrowsecurity OR c.relforcerowsecurity)
    UNION ALL
    SELECT 'p ' || policy.tablename || ' ' || policy.policyname || ' ' || md5(concat_ws(' ', policy.permissive,
        policy.roles::text, policy.cmd, quote_nullable(policy.qual), quote_nullable(policy.with_check)))
      FROM pg_catalog.pg_policies policy
      WHERE policy.schemaname = 'public'
  ) catalog)`;

/** True when this schema has the marks table (an unmigrated device does not: its reads and writes keep the old path). */
export const PAYMENT_SETTLEMENT_MARKS_READY_SQL =
  "SELECT to_regclass('public.native_payment_settlement_marks') IS NOT NULL AS ready";

/** This statement's derivation digest, computed once, as a CTE (settlement_digest) for the front of a WITH list. */
export const PAYMENT_SETTLEMENT_DIGEST_CTE = `settlement_digest AS MATERIALIZED (SELECT ${PAYMENT_SETTLEMENT_DIGEST_SQL} AS value)`;

/**
 * Whether the laundry_intakes row aliased `intake` has a verified settled mark, as one boolean expression (never null);
 * needs settlement_digest (PAYMENT_SETTLEMENT_DIGEST_CTE) in the WITH list. Verified: settled, the current digest, the
 * intake's state, cancellation time and customer, and the counts of price operation heads, allocations (every allocation
 * row of the intake, valid or not), 0원 confirmations and their invalidations. The snapshot total and flags stored on
 * the mark are not compared here: every price input of a confirmed intake changes only with a new price operation head
 * (counted), so they cannot move while the count stays.
 *
 * Shape (item 1, measured in stage B): one probe of the partial settled index per intake (store_id,
 * intake_id; index-only, the verified columns are included), and the four counts only for an intake that holds a settled
 * mark, each through its own (store_id, intake_id) index. A scalar subquery is never turned into a join, so the plan does
 * not depend on statistics. The earlier form (joins to per-store grouped counts) let PGlite without statistics pick a
 * nested-loop anti-join over the whole verified set: 4.8 s for 3,000 intakes against 2.8 s for the old statement, where
 * this form took 0.26 s (0.16 s with statistics).
 */
export const PAYMENT_SETTLEMENT_VERIFIED_SQL = `COALESCE((SELECT mark.derivation_digest = (SELECT digest.value FROM settlement_digest digest)
      AND mark.basis_intake_state = intake.intake_state
      AND mark.basis_cancelled_at IS NOT DISTINCT FROM intake.cancelled_at
      AND mark.basis_customer_id = intake.customer_id
      AND mark.basis_price_operation_count = (SELECT count(*) FROM price_operations operation
        WHERE operation.store_id = intake.store_id AND operation.intake_id = intake.id)
      AND mark.basis_allocation_count = (SELECT count(*) FROM native_payment_allocations allocation
        WHERE allocation.store_id = intake.store_id AND allocation.intake_id = intake.id)
      AND mark.basis_no_charge_confirmation_count = (SELECT count(*) FROM native_no_charge_confirmations confirmation
        WHERE confirmation.store_id = intake.store_id AND confirmation.intake_id = intake.id)
      AND mark.basis_no_charge_invalidation_count = (SELECT count(*) FROM native_no_charge_invalidations invalidation
        JOIN native_no_charge_confirmations confirmation
          ON confirmation.store_id = invalidation.store_id AND confirmation.id = invalidation.id
        WHERE invalidation.store_id = intake.store_id AND confirmation.intake_id = intake.id)
    FROM native_payment_settlement_marks mark
    WHERE mark.store_id = intake.store_id AND mark.intake_id = intake.id AND mark.settled), false)`;
