// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { PaymentTiming } from "@/domain/payment-timing";
import type { LaundryMethod } from "@/domain/laundry-method-contracts";
import { IntakeServiceError } from "@/server/errors";

/** Payment scheduling only: never changes prices, discounts or payment records. */
export function resolveIntakePaymentTiming(
  catalog: { effectivePaymentTiming?: PaymentTiming } | null,
  method: Pick<LaundryMethod, "kind"> | null,
  expected?: PaymentTiming,
): PaymentTiming {
  // The existing repair default uses its stable kind, never a name substring.
  const timing = method?.kind === "REPAIR" ? "POSTPAY" : catalog?.effectivePaymentTiming ?? "PREPAY";
  if (expected !== undefined && expected !== timing) {
    throw new IntakeServiceError("PAYMENT_TIMING_STALE",
      "상품의 선·후결제 설정이 바뀌었습니다. 최신 설정을 확인한 뒤 다시 접수해 주세요.", 409);
  }
  return timing;
}
