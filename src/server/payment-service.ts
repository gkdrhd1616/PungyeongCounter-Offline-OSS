// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { PaymentLedgerEntry } from "@/domain/payment-contracts";
import { PaymentLedgerReader, type PaymentLedgerDetailExtension } from "@/server/payment-ledger-reader";

export {
  PAYMENT_READ_CTES, paymentIntakeSummary, paymentListConditionDigest, paymentReadCtes, readCustomerPaymentSummary,
  readCustomerReceivableTotals, readPaymentHandoffSummaries, readPaymentListFacts, type PaymentIntakeRow,
  type PaymentReadCtesOptions,
} from "@/server/payment-ledger-reader";

const managedDetail: PaymentLedgerDetailExtension = {
  entryFieldsSql: "'mayHaveMobileHold', header.operation_key LIKE 'counter-hold-resolution:%',",
  async read(database, storeId, entries) {
    const mobileHoldPayments = new Set<string>();
    const offlineDelivery = new Map<string, NonNullable<PaymentLedgerEntry["offlineDelivery"]>>();
    if (entries.length && process.env.COUNTER_DATABASE_MODE === "local") {
      const paymentIds = entries.map(entry => entry.paymentId);
      for (const entry of entries) {
        if (entry.actorRole === "LOCAL_API") offlineDelivery.set(entry.paymentId, "LOCAL_ONLY");
      }
      const held = await database.query<{ resource_id: string }>(
        `SELECT resource_id FROM api_idempotency_keys
         WHERE store_id=$1 AND scope='offline-payment.capture-review.v1' AND resource_type='native_payment'
           AND idempotency_key=ANY($2::text[]) AND idempotency_key=resource_id::text`, [storeId, paymentIds]);
      for (const item of held.rows) offlineDelivery.set(item.resource_id, "CAPTURE_REVIEW");
      const available = await database.query<{ ready: boolean }>(`SELECT
        to_regclass('public.native_offline_payment_outbox') IS NOT NULL AND
        to_regclass('public.native_offline_payment_send_intents') IS NOT NULL AND
        to_regclass('public.native_offline_payment_send_receipts') IS NOT NULL AS ready`);
      if (available.rows[0]?.ready) {
        const deliveries = await database.query<{ payment_id: string; status: NonNullable<PaymentLedgerEntry["offlineDelivery"]> }>(
          `SELECT o.payment_id, CASE WHEN r.sequence IS NOT NULL THEN r.signed_receipt->'result'->>'status'
            WHEN i.sequence IS NOT NULL THEN 'AWAITING_RESULT' ELSE 'LOCAL' END AS status
           FROM native_offline_payment_outbox o
           LEFT JOIN native_offline_payment_send_intents i USING (sequence)
           LEFT JOIN native_offline_payment_send_receipts r USING (sequence)
           WHERE o.store_id=$1::uuid AND o.payment_id=ANY($2::uuid[])`, [storeId, paymentIds]);
        for (const delivery of deliveries.rows) offlineDelivery.set(delivery.payment_id, delivery.status);
      }
    }
    const resolvedIds = entries.filter(entry => entry.mayHaveMobileHold).map(entry => entry.paymentId);
    if (resolvedIds.length) {
      const readiness = await database.query<{ready:boolean}>(
        "SELECT to_regclass('public.native_payment_reflection_hold_resolutions') IS NOT NULL AS ready");
      if (readiness.rows[0]?.ready) {
        const linked = await database.query<{payment_id:string}>(
          `SELECT r.payment_id FROM native_payment_reflection_hold_resolutions r
           JOIN native_payment_reflection_holds h ON h.store_id=r.store_id AND h.id=r.hold_id
           WHERE r.store_id=$1 AND r.payment_id=ANY($2::uuid[]) AND h.evidence_source='ORDERHUB_PG'
             AND h.operation_key ~ '^ohpg:v1:h:[a-f0-9]{64}$'`, [storeId,resolvedIds]);
        for (const item of linked.rows) mobileHoldPayments.add(item.payment_id);
      }
    }
    return new Map(entries.map(({ paymentId }) => [paymentId, {
      ...(mobileHoldPayments.has(paymentId) ? { mobilePaymentHoldResolved: true as const } : {}),
      ...(offlineDelivery.has(paymentId) ? { offlineDelivery: offlineDelivery.get(paymentId) } : {}),
    }]));
  },
};

/** Existing managed reader. Standalone ledgers use PaymentLedgerReader directly. */
export class PaymentService extends PaymentLedgerReader {
  override getDetail(storeId: string, intakeId: string) {
    return this.readDetail(storeId, intakeId, managedDetail);
  }
}
