// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { createLocalLedgerBackup, openLocalLedgerBackup } from "@/offline/local-ledger-backup";

it("opens a verified archive as a separate ledger and rejects corrupt or mismatched backups", async () => {
  const live = await PGlite.create();
  let restored: PGlite | undefined;
  const identity = { storeId: randomUUID(), schemaSha256: "a".repeat(64) };
  try {
    await live.exec(`
      CREATE TABLE stores (id uuid PRIMARY KEY);
      CREATE TABLE offline_ledger_identity (store_id uuid NOT NULL, schema_sha256 text NOT NULL);
      CREATE TABLE laundry_intakes (id uuid PRIMARY KEY);
      CREATE TABLE laundry_items (id uuid PRIMARY KEY);
      CREATE TABLE tag_assignments (id uuid PRIMARY KEY);
      CREATE TABLE status_events (id uuid PRIMARY KEY);
      CREATE TABLE native_payment_headers (id uuid PRIMARY KEY, amount_won integer NOT NULL);
      CREATE TABLE native_payment_tenders (id uuid PRIMARY KEY);
      CREATE TABLE native_payment_allocations (id uuid PRIMARY KEY);
    `);
    await live.query("INSERT INTO stores VALUES ($1)", [identity.storeId]);
    await live.query("INSERT INTO offline_ledger_identity VALUES ($1, $2)", [identity.storeId, identity.schemaSha256]);
    await live.query("INSERT INTO native_payment_headers VALUES ($1, 400)", [randomUUID()]);

    const backup = await createLocalLedgerBackup(live, identity);
    await live.query("INSERT INTO native_payment_headers VALUES ($1, 600)", [randomUUID()]);
    const candidate = await openLocalLedgerBackup(backup, identity.schemaSha256);
    restored = candidate.database;
    expect(candidate.identity).toEqual(identity);
    expect((await restored.query("SELECT amount_won FROM native_payment_headers ORDER BY amount_won")).rows).toEqual([
      { amount_won: 400 },
    ]);
    expect((await live.query("SELECT amount_won FROM native_payment_headers ORDER BY amount_won")).rows).toEqual([
      { amount_won: 400 }, { amount_won: 600 },
    ]);

    const corrupt = Uint8Array.from(backup);
    corrupt[corrupt.length - 1] ^= 1;
    await expect(openLocalLedgerBackup(corrupt, identity.schemaSha256)).rejects.toMatchObject({ code: "INVALID_BACKUP" });
    await expect(openLocalLedgerBackup(backup.subarray(0, backup.length - 1), identity.schemaSha256))
      .rejects.toMatchObject({ code: "INVALID_BACKUP" });
    await expect(openLocalLedgerBackup(backup, "b".repeat(64))).rejects.toMatchObject({ code: "BACKUP_IDENTITY_MISMATCH" });
    const unsupported = Buffer.from(backup);
    const versionField = Buffer.from('"version":1', "ascii");
    const versionOffset = unsupported.indexOf(versionField);
    expect(versionOffset).toBeGreaterThan(0);
    unsupported.write('"version":2', versionOffset, versionField.length, "ascii");
    await expect(openLocalLedgerBackup(unsupported, identity.schemaSha256)).rejects.toMatchObject({ code: "INVALID_BACKUP" });

    // The envelope digest still matches the intact compressed bytes, but its claimed store differs from the DB marker.
    const relabelled = Buffer.from(backup);
    const marker = Buffer.from(identity.storeId, "ascii");
    const markerOffset = relabelled.indexOf(marker);
    expect(markerOffset).toBeGreaterThan(0);
    relabelled.write(randomUUID(), markerOffset, marker.length, "ascii");
    await expect(openLocalLedgerBackup(relabelled, identity.schemaSha256))
      .rejects.toMatchObject({ code: "BACKUP_IDENTITY_MISMATCH" });
    await live.query("INSERT INTO stores VALUES ($1)", [randomUUID()]);
    await expect(createLocalLedgerBackup(live, identity)).rejects.toMatchObject({ code: "BACKUP_IDENTITY_MISMATCH" });
  } finally {
    await restored?.close();
    await live.close();
  }
});
