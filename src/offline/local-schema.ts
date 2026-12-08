// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

// The same reviewed SQL projection, shipped without production schema inputs.
const digest = "8edc4465385f7be4939911d4bfa6ffdffc7f94a80f10aca914e82e03ee401cbb";
export async function buildOfflineCounterSchema(): Promise<string> {
  const sql = await readFile(new URL("./schema/offline.sql", import.meta.url), "utf8");
  if (createHash("sha256").update(sql).digest("hex") !== digest) throw new Error("Offline schema bytes changed");
  return sql;
}
