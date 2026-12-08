// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CustomerIdentityReviewCandidate } from "@/domain/customer-contracts";
import {
  hasSameCustomerIdentity,
  maskCustomerPhone,
  normalizeCustomerFullPhone,
  type CustomerIdentity,
  type CustomerIdentityCandidate,
} from "@/domain/customer-identity";
import type { QueryExecutor } from "@/server/database";

type CustomerIdentityRow = {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  memo: string | null;
  last_intake_date: Date | string | null;
  current_item_count: number | string;
};

function toDateOnly(value: Date | string | null): string | null {
  if (!value) return null;
  return typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

export async function findCustomerIdentityCandidates(
  queryable: QueryExecutor,
  storeId: string,
  identity: CustomerIdentity,
  options: { excludeCustomerId?: string; lockRows?: boolean } = {},
): Promise<CustomerIdentityCandidate[]> {
  const normalizedPhone = normalizeCustomerFullPhone(identity.phone);
  if (!normalizedPhone) return [];
  const parameters: unknown[] = [storeId, normalizedPhone];
  const excludeClause = options.excludeCustomerId ? "AND id <> $3" : "";
  if (options.excludeCustomerId) parameters.push(options.excludeCustomerId);
  const possibleMatches = await queryable.query<CustomerIdentityRow>(
    `SELECT id,
            name,
            phone_normalized AS phone,
            address_snapshot->>'address' AS address,
            address_snapshot->>'memo' AS memo,
            (SELECT MAX(intake.created_at)::date
               FROM laundry_intakes intake
              WHERE intake.store_id = customer.store_id
                AND intake.customer_id = customer.id) AS last_intake_date,
            (SELECT COUNT(*)::integer
               FROM laundry_intakes intake
               JOIN laundry_items item
                 ON item.intake_id = intake.id AND item.store_id = intake.store_id
              WHERE intake.store_id = customer.store_id
                AND intake.customer_id = customer.id
                AND intake.intake_state <> 'CANCELLED'
                AND item.cancelled_at IS NULL
                AND item.shipped_at IS NULL) AS current_item_count
       FROM customers customer
      WHERE customer.store_id = $1
        AND customer.phone_normalized = $2
        ${excludeClause}
      ORDER BY customer.created_at, customer.id
      ${options.lockRows ? "FOR UPDATE" : ""}`,
    parameters,
  );
  return possibleMatches.rows
    .filter((candidate) => hasSameCustomerIdentity(identity, candidate))
    .map((candidate) => ({
      id: candidate.id,
      name: candidate.name,
      phone: candidate.phone,
      ...(candidate.address ? { address: candidate.address } : {}),
      ...(candidate.memo ? { memo: candidate.memo } : {}),
      lastIntakeDate: toDateOnly(candidate.last_intake_date),
      currentItemCount: Number(candidate.current_item_count),
    }));
}

export function toCustomerIdentityReviewCandidates(
  candidates: CustomerIdentityCandidate[],
): CustomerIdentityReviewCandidate[] {
  return candidates.flatMap((candidate) => {
    const phoneMasked = maskCustomerPhone(candidate.phone);
    return phoneMasked ? [{
      id: candidate.id,
      name: candidate.name,
      phoneMasked,
      customerCode: candidate.id.slice(-6).toUpperCase(),
      lastIntakeDate: candidate.lastIntakeDate ?? null,
      currentItemCount: candidate.currentItemCount ?? 0,
    }] : [];
  });
}
