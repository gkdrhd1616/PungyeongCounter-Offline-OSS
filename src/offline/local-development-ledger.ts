// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import { hashCounterPin } from "@/auth/counter-pin";
import { ensureDefaultLaundryMethods } from "@/device-core/pricing/laundry-method-read";
import { LOCAL_FINISHED_SHELF_CODE } from "@/offline/local-garment-work";
import {
  LOCAL_LEDGER_BACKUP_MAX_BYTES, openLocalLedgerBackup,
} from "@/offline/local-ledger-backup";
import { buildOfflineCounterSchema } from "@/offline/local-schema";
import type { LaundryDatabase } from "@/server/database";

const fixtureFormat = "counter-offline-development.v1";
const configFile = "offline-development.json";
const databaseFolder = "ledger";
const pinSchema = z.string().regex(/^\d{4,12}$/);
const configSchema = z.object({
  format: z.literal(fixtureFormat), storeId: z.uuid(), schemaSha256: z.hash("sha256"),
  pinHash: z.string().min(1), sessionSecret: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
type Config = z.infer<typeof configSchema>;

async function schema() {
  const sql = await buildOfflineCounterSchema();
  return { sql, sha256: createHash("sha256").update(sql).digest("hex") };
}

async function config(storeId: string, sha256: string, pinInput: string): Promise<Config> {
  const pin = pinSchema.parse(pinInput);
  return {
    format: fixtureFormat, storeId, schemaSha256: sha256,
    pinHash: await hashCounterPin(pin), sessionSecret: randomBytes(32).toString("hex"),
  };
}

function localDatabase(pglite: PGlite): LaundryDatabase {
  return {
    query: (sql, parameters) => pglite.query(sql, parameters),
    transaction: (callback) => pglite.transaction((tx) => callback(tx)),
  };
}

async function seedDemo(pglite: PGlite, storeId: string, sha256: string) {
  const db = localDatabase(pglite);
  await db.transaction(async (tx) => {
    await tx.query("INSERT INTO stores (id,code,name) VALUES ($1::uuid,'DEMO','합성 세탁소')", [storeId]);
    await tx.query("INSERT INTO offline_ledger_identity (store_id,schema_sha256) VALUES ($1,$2)", [storeId, sha256]);
    await tx.query(
      "INSERT INTO storage_locations (id,store_id,code,label,kind) VALUES ($1,$2,$3,'합성 완성 보관대','SHELF')",
      [randomUUID(), storeId, LOCAL_FINISHED_SHELF_CODE],
    );
    const catalogId = randomUUID();
    await tx.query(`INSERT INTO price_catalog_versions
      (id,store_id,version_key,source_file_name,source_sha256,visit_discount_basis_points,surcharge_combination)
      VALUES ($1,$2,'offline-demo','synthetic',$3,0,'SUM')`, [catalogId, storeId, "0".repeat(64)]);
    for (const [position, item] of [[1, { name: "합성 셔츠", won: 400 }], [2, { name: "합성 바지", won: 600 }]] as const) {
      await tx.query(`INSERT INTO price_catalog_items
        (id,store_id,catalog_version_id,source_key,source_sheet,source_row,source_item_name,source_category,
         source_list_price_won,item_name,category,base_item_name,base_price_won,surcharge_won,list_price_won,
         price_status,customer_visible,category_sort,sort_order)
        VALUES ($1,$2,$3,$1,'synthetic',$4,$5,'합성',$6,$5,'합성',$5,$6,0,$6,'CONFIRMED',true,1,$4)`,
      [randomUUID(), storeId, catalogId, position, item.name, item.won]);
    }
    await ensureDefaultLaundryMethods(tx, storeId);
  });
}

async function writeConfig(root: string, value: Config) {
  await writeFile(join(root, configFile), JSON.stringify(value), { flag: "wx", mode: 0o600 });
}

export async function initializeOfflineDevelopment(target: string, pin: string): Promise<void> {
  const root = resolve(target);
  const current = await schema();
  const credentials = await config(randomUUID(), current.sha256, pin);
  await mkdir(root, { mode: 0o700 });
  await mkdir(join(root, databaseFolder), { mode: 0o700 });
  const pglite = await PGlite.create(join(root, databaseFolder));
  try {
    await pglite.exec(current.sql);
    await seedDemo(pglite, credentials.storeId, current.sha256);
  } finally {
    await pglite.close();
  }
  await writeConfig(root, credentials);
}

async function assertPrivate(path: string, kind: "directory" | "file") {
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || !(kind === "directory" ? stat.isDirectory() : stat.isFile())
    || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error("오프라인 개발 장부 전용 폴더와 파일 권한을 확인해 주세요.");
  }
}

async function assertIdentity(database: PGlite, expected: Config) {
  const { rows } = await database.query<{ store_id: string; schema_sha256: string }>(
    "SELECT store_id::text, schema_sha256 FROM offline_ledger_identity",
  );
  const stores = await database.query<{ id: string }>("SELECT id::text FROM stores");
  if (rows.length !== 1 || rows[0].store_id !== expected.storeId || rows[0].schema_sha256 !== expected.schemaSha256
    || stores.rows.length !== 1 || stores.rows[0].id !== expected.storeId) {
    throw new Error("합성 오프라인 장부의 매장 또는 스키마가 일치하지 않습니다.");
  }
}

export async function openOfflineDevelopment(target: string) {
  const root = resolve(target);
  await assertPrivate(root, "directory");
  await assertPrivate(join(root, configFile), "file");
  await assertPrivate(join(root, databaseFolder), "directory");
  const credentials = configSchema.parse(JSON.parse(await readFile(join(root, configFile), "utf8")));
  if (credentials.schemaSha256 !== (await schema()).sha256) throw new Error("개발 장부의 스키마 판이 일치하지 않습니다.");
  const lockName = join(root, "ledger.lock");
  const lock = await open(lockName, "wx", 0o600);
  let pglite: PGlite | undefined;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { await pglite?.close(); } finally {
      await lock.close();
    }
    await unlink(lockName);
  };
  try {
    pglite = await PGlite.create(join(root, databaseFolder));
    await assertIdentity(pglite, credentials);
    return { credentialConfig: credentials, pglite, database: localDatabase(pglite), close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function restoreOfflineDevelopment(archivePath: string, target: string, pin: string): Promise<void> {
  const { sha256 } = await schema();
  const root = resolve(target);
  const archiveFile = await open(archivePath, "r");
  let archive: Uint8Array;
  try {
    const stat = await archiveFile.stat();
    if (!stat.isFile() || stat.size > LOCAL_LEDGER_BACKUP_MAX_BYTES) throw new Error("오프라인 백업 파일 크기를 확인해 주세요.");
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await archiveFile.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length || (await archiveFile.stat()).size !== bytes.length) throw new Error("백업 읽기 중 파일이 변경됐습니다.");
    archive = bytes;
  } finally {
    await archiveFile.close();
  }
  pinSchema.parse(pin);
  const restored = await openLocalLedgerBackup(archive, sha256);
  try {
    const credentials = await config(restored.identity.storeId, sha256, pin);
    await mkdir(root, { mode: 0o700 });
    await mkdir(join(root, databaseFolder), { mode: 0o700 });
    const local = await PGlite.create({
      dataDir: join(root, databaseFolder),
      loadDataDir: await restored.database.dumpDataDir("gzip"),
    });
    try {
      await assertIdentity(local, credentials);
    } finally {
      await local.close();
    }
    await writeConfig(root, credentials);
  } finally {
    await restored.database.close();
  }
}
