// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { extractDataDirectoryTarGz } from "@/server/local-pglite-backup-tar";

const format = "PUNGGYEONG-OFFLINE-LEDGER";
const signature = Buffer.from(`${format}\n`, "ascii");
const version = 1;
const maximumManifestBytes = 1024;
const maximumCompressedBytes = 32 * 1024 * 1024;
const maximumDecodedPayloadBytes = 96 * 1024 * 1024;
const payloadOffsetStart = signature.length + 4;
export const LOCAL_LEDGER_BACKUP_MAX_BYTES = payloadOffsetStart + maximumManifestBytes + maximumCompressedBytes;

export type LocalLedgerBackupIdentity = Readonly<{ storeId: string; schemaSha256: string }>;

type BackupManifest = Readonly<{
  version: typeof version;
  storeId: string;
  schemaSha256: string;
  postgresMajor: number;
  compressedBytes: number;
  payloadSha256: string;
}>;

export class LocalLedgerBackupError extends Error {
  constructor(readonly code: "INVALID_BACKUP" | "BACKUP_TOO_LARGE" | "BACKUP_IDENTITY_MISMATCH", message: string) {
    super(message);
    this.name = "LocalLedgerBackupError";
  }
}

const requiredTables = [
  "offline_ledger_identity", "stores", "laundry_intakes", "laundry_items", "tag_assignments", "status_events",
  "native_payment_headers", "native_payment_tenders", "native_payment_allocations",
];

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validStoreId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

function invalidBackup(message = "오프라인 장부 백업 형식을 확인해 주세요."): LocalLedgerBackupError {
  return new LocalLedgerBackupError("INVALID_BACKUP", message);
}

function identityMismatch(): LocalLedgerBackupError {
  return new LocalLedgerBackupError("BACKUP_IDENTITY_MISMATCH", "백업의 매장 또는 장부 스키마가 일치하지 않습니다.");
}

async function inspectLedger(database: PGlite, expected: LocalLedgerBackupIdentity): Promise<number> {
  const tables = await database.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  const names = new Set(tables.rows.map(({ tablename }) => tablename));
  if (requiredTables.some((name) => !names.has(name)) || [...names].some((name) =>
    /^(?:app_users$|integration_|counter_(?:change_feed|sync_|native_)|payment_(?:execution|reconciliation|provider|terminals)|orderhub_|ezhara_|locker_|native_offline_payment_|mobile_)/.test(name),
  )) throw identityMismatch();
  const identities = await database.query<{ store_id: string; schema_sha256: string }>(
    "SELECT store_id::text, schema_sha256 FROM public.offline_ledger_identity LIMIT 2",
  );
  const stores = await database.query<{ id: string }>("SELECT id::text FROM public.stores LIMIT 2");
  if (identities.rows.length !== 1 || identities.rows[0].store_id !== expected.storeId
    || identities.rows[0].schema_sha256 !== expected.schemaSha256
    || stores.rows.length !== 1 || stores.rows[0].id !== expected.storeId) {
    throw identityMismatch();
  }
  const postgres = await database.query<{ server_version_num: string }>("SHOW server_version_num");
  const postgresMajor = Math.floor(Number(postgres.rows[0]?.server_version_num) / 10000);
  if (!Number.isSafeInteger(postgresMajor) || postgresMajor <= 0) throw invalidBackup();
  return postgresMajor;
}

function encodeManifest(manifest: BackupManifest): Buffer {
  return Buffer.from(JSON.stringify({
    version: manifest.version,
    storeId: manifest.storeId,
    schemaSha256: manifest.schemaSha256,
    postgresMajor: manifest.postgresMajor,
    compressedBytes: manifest.compressedBytes,
    payloadSha256: manifest.payloadSha256,
  }), "utf8");
}

function readEnvelope(archive: Uint8Array): { manifest: BackupManifest; payload: Buffer } {
  if (archive.byteLength > LOCAL_LEDGER_BACKUP_MAX_BYTES) {
    throw new LocalLedgerBackupError("BACKUP_TOO_LARGE", "개발판 장부의 백업 크기 한도를 넘었습니다.");
  }
  const bytes = Buffer.from(archive);
  if (bytes.byteLength <= payloadOffsetStart || !bytes.subarray(0, signature.length).equals(signature)) throw invalidBackup();
  const manifestSize = bytes.readUInt32BE(signature.length);
  const payloadOffset = payloadOffsetStart + manifestSize;
  if (manifestSize === 0 || manifestSize > maximumManifestBytes || payloadOffset >= bytes.byteLength) throw invalidBackup();
  const manifestBytes = bytes.subarray(payloadOffsetStart, payloadOffset);
  let decoded: unknown;
  try {
    decoded = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    throw invalidBackup();
  }
  if (!decoded || typeof decoded !== "object") throw invalidBackup();
  const manifest = decoded as Partial<BackupManifest>;
  const payload = bytes.subarray(payloadOffset);
  if (manifest.version !== version || !validStoreId(manifest.storeId) || !validDigest(manifest.schemaSha256)
    || !Number.isSafeInteger(manifest.postgresMajor) || Number(manifest.postgresMajor) <= 0
    || manifest.compressedBytes !== payload.byteLength || payload.byteLength > maximumCompressedBytes
    || !validDigest(manifest.payloadSha256) || manifest.payloadSha256 !== sha256(payload)) throw invalidBackup();
  const checked = manifest as BackupManifest;
  if (!manifestBytes.equals(encodeManifest(checked))) throw invalidBackup();
  return { manifest: checked, payload };
}

/** Validate archive shape and resource bounds in private scratch space before asking PGlite to load the bytes. */
async function validateDataDirectory(payload: Uint8Array, postgresMajor: number): Promise<void> {
  const staging = await mkdtemp(join(tmpdir(), "counter-offline-backup-"));
  try {
    const archivePath = join(staging, "data.tar.gz");
    const dataPath = join(staging, "data");
    await writeFile(archivePath, payload, { mode: 0o600, flag: "wx" });
    await extractDataDirectoryTarGz(archivePath, dataPath, {
      maximumBytes: maximumDecodedPayloadBytes,
      limits: { compressedBytes: maximumCompressedBytes, entries: 4096, headers: 4096 },
    });
    const marker = join(dataPath, "PG_VERSION");
    const entry = await lstat(marker);
    if (!entry.isFile() || entry.size > 16 || (await readFile(marker, "utf8")).trim() !== String(postgresMajor)) {
      throw invalidBackup();
    }
  } catch {
    throw invalidBackup("백업에 호환되는 장부 데이터가 없습니다.");
  } finally {
    try {
      await rm(staging, { recursive: true, force: true });
    } catch {
      throw invalidBackup("백업 검증을 마치지 못했습니다.");
    }
  }
}

/** The caller keeps the local ledger's writes paused through capture. */
export async function createLocalLedgerBackup(
  database: PGlite,
  identity: LocalLedgerBackupIdentity,
): Promise<Uint8Array<ArrayBuffer>> {
  const { storeId, schemaSha256 } = identity;
  if (!validStoreId(storeId) || !validDigest(schemaSha256)) throw identityMismatch();
  const postgresMajor = await inspectLedger(database, { storeId, schemaSha256 });
  const dump = await database.dumpDataDir("gzip");
  if (dump.size > maximumCompressedBytes) {
    throw new LocalLedgerBackupError("BACKUP_TOO_LARGE", "개발판 장부의 백업 크기 한도를 넘었습니다.");
  }
  const payload = new Uint8Array(await dump.arrayBuffer());
  await validateDataDirectory(payload, postgresMajor);
  const manifest = encodeManifest({
    version, storeId, schemaSha256, postgresMajor, compressedBytes: payload.byteLength, payloadSha256: sha256(payload),
  });
  const archive = new Uint8Array(payloadOffsetStart + manifest.length + payload.length);
  archive.set(signature);
  new DataView(archive.buffer).setUint32(signature.length, manifest.length);
  archive.set(manifest, payloadOffsetStart);
  archive.set(payload, payloadOffsetStart + manifest.length);
  return archive;
}

/**
 * Check a developer-created backup and return an isolated in-memory candidate.
 * The caller owns its lifecycle and may persist it only into a separately reserved new location.
 */
export async function openLocalLedgerBackup(
  archive: Uint8Array,
  expectedSchemaSha256: string,
): Promise<{ database: PGlite; identity: LocalLedgerBackupIdentity }> {
  const { manifest, payload } = readEnvelope(archive);
  if (!validDigest(expectedSchemaSha256) || manifest.schemaSha256 !== expectedSchemaSha256) throw identityMismatch();
  const identity = { storeId: manifest.storeId, schemaSha256: manifest.schemaSha256 };
  await validateDataDirectory(payload, manifest.postgresMajor);
  let database: PGlite | undefined;
  try {
    database = await PGlite.create({ loadDataDir: new Blob([Uint8Array.from(payload)]) });
    if (await inspectLedger(database, identity) !== manifest.postgresMajor) throw invalidBackup();
    return { database, identity };
  } catch (error) {
    await database?.close().catch(() => undefined);
    throw error instanceof LocalLedgerBackupError ? error : invalidBackup();
  }
}
