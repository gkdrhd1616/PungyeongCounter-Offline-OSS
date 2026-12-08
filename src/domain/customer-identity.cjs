// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

'use strict';
function normalizeCustomerIdentityName(value) {
  if (typeof value !== 'string') return null;
  return value.normalize('NFKC').replace(/\p{White_Space}+/gu, '').toLocaleLowerCase('ko-KR') || null;
}
function normalizeCustomerFullPhone(value) {
  return typeof value === 'string' ? value.replace(/\D/g, '') || null : null;
}
function hasSameCustomerIdentity(left, right) {
  const name = normalizeCustomerIdentityName(left.name), phone = normalizeCustomerFullPhone(left.phone);
  return Boolean(name && phone && name === normalizeCustomerIdentityName(right.name)
    && phone === normalizeCustomerFullPhone(right.phone));
}
module.exports = { normalizeCustomerIdentityName, normalizeCustomerFullPhone, hasSameCustomerIdentity };
