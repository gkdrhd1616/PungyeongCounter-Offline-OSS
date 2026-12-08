// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { QueryExecutor } from "./database";

// No locker service, credentials, transport or bound locker data exists in this standalone edition.
export async function assertItemsOutsideLocker(_tx: QueryExecutor, _storeId: string, _itemIds: readonly string[]) {}
export async function readLockerHandoffRows(_tx: QueryExecutor, _storeId: string, _itemIds: readonly string[]) {
  return new Map<string, { transactionId: string; status: never; bindingId: string; revision?: number; holdReasons: string[] }>();
}
export async function lockerReadJoin(_tx: QueryExecutor) {
  return "LEFT JOIN (SELECT NULL::text AS status) locker ON true";
}
