// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { normalizeCustomerFullPhone } from './customer-identity.cjs';
export { normalizeCustomerIdentityName, normalizeCustomerFullPhone, hasSameCustomerIdentity } from './customer-identity.cjs';
export type CustomerIdentity = {
  name: string;
  phone: string | null | undefined;
};

export type CustomerIdentityCandidate = CustomerIdentity & {
  id: string;
  address?: string;
  memo?: string;
  lastIntakeDate?: string | null;
  currentItemCount?: number;
};

export function maskCustomerPhone(value: string | null | undefined): string | null {
  const digits = normalizeCustomerFullPhone(value);
  if (!digits) return null;
  if (digits.length < 8) return "****";
  return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
}
