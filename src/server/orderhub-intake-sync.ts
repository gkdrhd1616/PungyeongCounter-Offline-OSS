// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { QueryExecutor } from "./database";
// Local-only boundary. Shared reads find no external order, and any unexpected send is rejected.
export const ORDERHUB_DELIVERY_EXPORTED_EVENT = "LAUNDRY_DELIVERY_EXPORTED" as const;
export async function readOrderHubSyncOrderId(_tx: QueryExecutor, _storeId: string, _intakeId: string,
  _intake: { source: string; source_order_id: string | null }): Promise<string | null> {
  return null;
}
export async function queueOrderHubIntakeEvent(..._args: unknown[]): Promise<never> {
  throw new Error("Central event publishing is unavailable in the standalone edition");
}
