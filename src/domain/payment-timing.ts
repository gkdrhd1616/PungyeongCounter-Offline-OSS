// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

// Scheduling a payment is not evidence that money was received.
export const PAYMENT_TIMINGS = ["PREPAY", "POSTPAY"] as const;
export type PaymentTiming = (typeof PAYMENT_TIMINGS)[number];
export const paymentTimingSchema = z.enum(PAYMENT_TIMINGS);

/** A catalog item may override its category; absent catalog policy means prepay. */
export function resolvePaymentTiming(
  itemTiming?: PaymentTiming | null,
  categoryTiming?: PaymentTiming | null,
): PaymentTiming {
  return itemTiming ?? categoryTiming ?? "PREPAY";
}
