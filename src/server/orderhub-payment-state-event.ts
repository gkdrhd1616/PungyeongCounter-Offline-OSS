// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { QueryExecutor } from "./database";
export async function appendOrderHubPaymentStates(_tx: QueryExecutor, _storeId: string, _items: string[], _cause: string) {
  // A local ledger has no remote order and sends no payment events.
}
