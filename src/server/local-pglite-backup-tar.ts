// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, unlink } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { createGunzip } from "node:zlib";

// Bounded-memory ustar support for local PGlite backups. The layout matches
// PGlite's own dumpDataDir() archive ("/relative/path" names, directory
// entries without a trailing slash), so PGlite.create({ loadDataDir }) and a
// system tar can both restore an archive written here.

const BLOCK_SIZE = 512;
const END_OF_ARCHIVE_BYTES = 2 * BLOCK_SIZE;
const COPY_CHUNK_BYTES = 1024 * 1024;
const MAXIMUM_ENTRY_BYTES = 8 ** 11 - 1;
const MAXIMUM_NAME_BYTES = 100;
const MAXIMUM_PREFIX_BYTES = 155;
// A header plus the most padding one entry can add.
const MAXIMUM_ENTRY_OVERHEAD_BYTES = BLOCK_SIZE + BLOCK_SIZE - 1;
const COMPRESSED_SLACK_BYTES = 64 * 1024;

/**
 * Work bounds for listing and extracting a data directory, enforced
 * incrementally before anything is listed, retained or created past them.
 * entries counts every visited or created file and directory, depth counts
 * path segments, headers counts every processed tar header (repeated directory
 * headers included) and trailingZeroBytes bounds the zero suffix after the end
 * marker on its own. Overrides may only lower a bound.
 */
export const DATA_DIRECTORY_TAR_LIMITS = Object.freeze({
  entries: 100_000,
  depth: 8,
  headers: 100_000,
  trailingZeroBytes: 1024 * 1024,
});
export type DataDirectoryTarLimits = { readonly [Key in keyof typeof DATA_DIRECTORY_TAR_LIMITS]: number };
/** Extraction also bounds the decoded tar stream and the compressed input. */
export type DataDirectoryTarExtractLimits = DataDirectoryTarLimits & {
  readonly decodedBytes: number;
  readonly compressedBytes: number;
};

export class LocalBackupTarError extends Error {
  constructor(
    readonly reason: "INVALID_ARCHIVE" | "LIMIT_EXCEEDED" | "UNSUPPORTED_ENTRY",
    message: string,
  ) {
    super(message);
    this.name = "LocalBackupTarError";
  }
}

export type DataDirectoryTarEntry = {
  readonly archiveName: string;
  readonly mode: number;
  readonly mtimeSeconds: number;
  readonly size: number;
  readonly sourcePath: string;
  readonly type: "directory" | "file";
};

function paddedSize(size: number): number {
  return Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
}

function lowerOnly(name: string, value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new Error(`backup tar ${name} bound must be between 1 and ${maximum}`);
  }
  return value;
}

export function resolveDataDirectoryTarLimits(overrides: Partial<DataDirectoryTarLimits> = {}): DataDirectoryTarLimits {
  const limits = {} as Record<keyof DataDirectoryTarLimits, number>;
  for (const key of Object.keys(DATA_DIRECTORY_TAR_LIMITS) as Array<keyof DataDirectoryTarLimits>) {
    limits[key] = lowerOnly(key, overrides[key] ?? DATA_DIRECTORY_TAR_LIMITS[key], DATA_DIRECTORY_TAR_LIMITS[key]);
  }
  return limits;
}

/**
 * Default stream bounds for a payload cap: every header with its worst-case
 * padding, the end marker and the trailing zero allowance on top of the
 * payload, and a deflate stored-block margin for the compressed input.
 */
export function dataDirectoryTarStreamBounds(
  maximumBytes: number,
  limits: DataDirectoryTarLimits = DATA_DIRECTORY_TAR_LIMITS,
): { decodedBytes: number; compressedBytes: number } {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes <= 0) {
    throw new Error("backup tar payload bound must be a positive safe integer");
  }
  const decodedBytes = maximumBytes + limits.headers * MAXIMUM_ENTRY_OVERHEAD_BYTES
    + END_OF_ARCHIVE_BYTES + limits.trailingZeroBytes;
  const compressedBytes = decodedBytes + Math.ceil(decodedBytes / 1024) + COMPRESSED_SLACK_BYTES;
  if (!Number.isSafeInteger(decodedBytes) || !Number.isSafeInteger(compressedBytes)) {
    throw new Error("backup tar stream bounds overflow");
  }
  return { decodedBytes, compressedBytes };
}

export function resolveDataDirectoryTarExtractLimits(
  maximumBytes: number,
  overrides: Partial<DataDirectoryTarExtractLimits> = {},
): DataDirectoryTarExtractLimits {
  const { decodedBytes, compressedBytes, ...tarOverrides } = overrides;
  const limits = resolveDataDirectoryTarLimits(tarOverrides);
  const derived = dataDirectoryTarStreamBounds(maximumBytes, limits);
  return {
    ...limits,
    decodedBytes: lowerOnly("decodedBytes", decodedBytes ?? derived.decodedBytes, derived.decodedBytes),
    compressedBytes: lowerOnly("compressedBytes", compressedBytes ?? derived.compressedBytes, derived.compressedBytes),
  };
}

function limitExceeded(message: string): LocalBackupTarError {
  return new LocalBackupTarError("LIMIT_EXCEEDED", message);
}

/**
 * Lists a data directory depth-first in a stable order. Symlinks and special
 * files fail closed; `includeFile` receives the POSIX path relative to `root`.
 * Names are pulled incrementally against one visited-entry budget for the
 * whole tree, excluded files included, and sorted only once bounded; a path
 * deeper than the depth bound fails before it is examined.
 */
export async function listDataDirectoryEntries(
  root: string,
  includeFile: (relativePath: string) => boolean = () => true,
  overrides: Partial<Pick<DataDirectoryTarLimits, "entries" | "depth">> = {},
): Promise<DataDirectoryTarEntry[]> {
  const limits = resolveDataDirectoryTarLimits(overrides);
  const entries: DataDirectoryTarEntry[] = [];
  let visited = 0;
  const boundedNames = async (directory: string): Promise<string[]> => {
    const names: string[] = [];
    // The iterator closes the directory when the loop ends or throws.
    for await (const entry of await opendir(directory)) {
      visited += 1;
      if (visited > limits.entries) throw limitExceeded("local PGlite data directory has more entries than the backup bound");
      names.push(entry.name);
    }
    return names.sort();
  };
  const visit = async (directory: string, relativeDirectory: string, depth: number): Promise<void> => {
    for (const name of await boundedNames(directory)) {
      if (depth + 1 > limits.depth) throw limitExceeded("local PGlite data directory is deeper than the backup bound");
      const sourcePath = path.join(directory, name);
      const relativePath = relativeDirectory ? `${relativeDirectory}/${name}` : name;
      const metadata = await lstat(sourcePath);
      if (metadata.isSymbolicLink()) {
        throw new LocalBackupTarError("UNSUPPORTED_ENTRY", "local PGlite data directory cannot contain symlinks");
      }
      const common = {
        archiveName: `/${relativePath}`,
        mode: metadata.mode & 0o7777,
        mtimeSeconds: Math.max(0, Math.floor(metadata.mtimeMs / 1_000)),
        sourcePath,
      };
      if (metadata.isDirectory()) {
        entries.push({ ...common, size: 0, type: "directory" });
        await visit(sourcePath, relativePath, depth + 1);
      } else if (metadata.isFile()) {
        if (!includeFile(relativePath)) continue;
        if (metadata.size > MAXIMUM_ENTRY_BYTES) {
          throw new LocalBackupTarError("LIMIT_EXCEEDED", "local PGlite data file exceeds the ustar entry size");
        }
        entries.push({ ...common, size: metadata.size, type: "file" });
      } else {
        throw new LocalBackupTarError("UNSUPPORTED_ENTRY", "local PGlite data directory contains an unsupported entry");
      }
    }
  };
  await visit(root, "", 0);
  return entries;
}

export function dataDirectoryTarSize(entries: readonly DataDirectoryTarEntry[]): number {
  return entries.reduce(
    (total, entry) => total + BLOCK_SIZE + paddedSize(entry.size),
    END_OF_ARCHIVE_BYTES,
  );
}

function writeOctal(header: Buffer, value: number, offset: number, width: number): void {
  const digits = value.toString(8);
  if (!Number.isSafeInteger(value) || value < 0 || digits.length > width - 1) {
    throw new LocalBackupTarError("UNSUPPORTED_ENTRY", "backup entry metadata does not fit the ustar header");
  }
  header.write(`${digits.padStart(width - 1, "0")}\0`, offset, width, "ascii");
}

function splitUstarName(name: string): { name: string; prefix: string } {
  if (Buffer.byteLength(name) <= MAXIMUM_NAME_BYTES) return { name, prefix: "" };
  for (let index = name.lastIndexOf("/"); index > 0; index = name.lastIndexOf("/", index - 1)) {
    const prefix = name.slice(0, index);
    const rest = name.slice(index + 1);
    if (rest && Buffer.byteLength(rest) <= MAXIMUM_NAME_BYTES
      && Buffer.byteLength(prefix) <= MAXIMUM_PREFIX_BYTES) {
      return { name: rest, prefix };
    }
  }
  throw new LocalBackupTarError("UNSUPPORTED_ENTRY", "backup entry path is too long for ustar");
}

function headerChecksum(header: Buffer): number {
  let checksum = 0;
  for (let index = 0; index < BLOCK_SIZE; index += 1) {
    checksum += index >= 148 && index < 156 ? 0x20 : header[index];
  }
  return checksum;
}

function createHeader(entry: DataDirectoryTarEntry): Buffer {
  const header = Buffer.alloc(BLOCK_SIZE, 0);
  const { name, prefix } = splitUstarName(entry.archiveName);
  header.write(name, 0, MAXIMUM_NAME_BYTES, "utf8");
  writeOctal(header, entry.mode, 100, 8);
  writeOctal(header, 0, 108, 8);
  writeOctal(header, 0, 116, 8);
  writeOctal(header, entry.type === "file" ? entry.size : 0, 124, 12);
  writeOctal(header, entry.mtimeSeconds, 136, 12);
  header.write(entry.type === "file" ? "0" : "5", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  header.write(prefix, 345, MAXIMUM_PREFIX_BYTES, "utf8");
  header.write(`${headerChecksum(header).toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

/**
 * Streams the listed entries into a new uncompressed tar file using one
 * fixed-size copy buffer. The caller owns any lock that keeps the source
 * stable; a file whose size changed fails the write and removes the target.
 */
export async function writeDataDirectoryTar(
  entries: readonly DataDirectoryTarEntry[],
  targetPath: string,
): Promise<number> {
  const target = await open(
    targetPath,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  let position = 0;
  const write = async (bytes: Buffer): Promise<void> => {
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesWritten } = await target.write(bytes, offset, bytes.length - offset, position);
      if (bytesWritten <= 0) throw new Error("backup staging write made no progress");
      offset += bytesWritten;
      position += bytesWritten;
    }
  };
  let completed = false;
  try {
    for (const entry of entries) {
      await write(createHeader(entry));
      if (entry.type !== "file") continue;
      const source = await open(entry.sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        let copied = 0;
        while (copied < entry.size) {
          const length = Math.min(buffer.length, entry.size - copied);
          const { bytesRead } = await source.read(buffer, 0, length, copied);
          if (bytesRead <= 0) {
            throw new LocalBackupTarError("UNSUPPORTED_ENTRY", "local PGlite data file changed during backup");
          }
          await write(buffer.subarray(0, bytesRead));
          copied += bytesRead;
        }
        const { bytesRead: trailing } = await source.read(buffer, 0, 1, copied);
        if (trailing !== 0) {
          throw new LocalBackupTarError("UNSUPPORTED_ENTRY", "local PGlite data file changed during backup");
        }
      } finally {
        await source.close().catch(() => undefined);
      }
      const padding = paddedSize(entry.size) - entry.size;
      if (padding > 0) await write(Buffer.alloc(padding, 0));
    }
    await write(Buffer.alloc(END_OF_ARCHIVE_BYTES, 0));
    completed = true;
    return position;
  } finally {
    await target.close().catch(() => undefined);
    if (!completed) await unlink(targetPath).catch(() => undefined);
  }
}

class ChunkReader {
  private readonly chunks: Buffer[] = [];
  private buffered = 0;
  private finished = false;
  private decoded = 0;

  constructor(
    private readonly iterator: AsyncIterator<unknown>,
    private readonly maximumDecodedBytes: number,
  ) {}

  /** Pulls one decoded chunk, counted against the decoded bound before it is retained. */
  private async next(): Promise<Buffer | null> {
    while (!this.finished) {
      const next = await this.iterator.next();
      if (next.done) {
        this.finished = true;
        break;
      }
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value as Uint8Array);
      if (chunk.length === 0) continue;
      this.decoded += chunk.length;
      if (this.decoded > this.maximumDecodedBytes) {
        throw limitExceeded("backup archive decoded stream exceeds the restore limit");
      }
      return chunk;
    }
    return null;
  }

  private async fill(minimum: number): Promise<void> {
    while (this.buffered < minimum) {
      const chunk = await this.next();
      if (!chunk) break;
      this.chunks.push(chunk);
      this.buffered += chunk.length;
    }
  }

  /** Returns exactly `length` bytes, or null when the stream ends first. */
  async read(length: number): Promise<Buffer | null> {
    await this.fill(length);
    if (this.buffered < length) return null;
    const result = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const head = this.chunks[0];
      const take = Math.min(head.length, length - offset);
      head.copy(result, offset, 0, take);
      offset += take;
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
    }
    this.buffered -= length;
    return result;
  }

  /**
   * Consumes the rest of the stream after the first zero block. One more block
   * completes the end marker; zeros beyond it are a suffix bounded on its own,
   * whatever payload or header allowance went unused. Any non-zero byte is invalid.
   */
  async drainEnd(maximumTrailingZeroBytes: number): Promise<void> {
    let drained = 0;
    const take = (chunk: Buffer): void => {
      if (chunk.some((byte) => byte !== 0)) {
        throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive has data after its end marker");
      }
      drained += chunk.length;
      if (drained - BLOCK_SIZE > maximumTrailingZeroBytes) {
        throw limitExceeded("backup archive zero suffix exceeds the restore limit");
      }
    };
    for (const chunk of this.chunks.splice(0)) take(chunk);
    this.buffered = 0;
    for (let chunk = await this.next(); chunk; chunk = await this.next()) take(chunk);
    if (drained < BLOCK_SIZE) {
      throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive end marker is truncated");
    }
  }
}

function readField(header: Buffer, offset: number, length: number): string {
  const field = header.subarray(offset, offset + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString("utf8");
}

function readOctalField(header: Buffer, offset: number, length: number): number {
  const text = readField(header, offset, length).trim();
  if (!/^[0-7]+$/.test(text)) {
    throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive has an invalid numeric header field");
  }
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) {
    throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive numeric header field is out of range");
  }
  return value;
}

function safeRelativeArchivePath(header: Buffer): string {
  const name = readField(header, 0, MAXIMUM_NAME_BYTES);
  const prefix = readField(header, 345, MAXIMUM_PREFIX_BYTES);
  const combined = prefix ? `${prefix}/${name}` : name;
  const segments = combined.replace(/^(?:\.?\/)+/, "").replace(/\/+$/, "").split("/");
  if (segments.length === 0
    || segments.some((segment) => segment === "" || segment === "." || segment === ".."
      || /[\\:\0]/.test(segment))) {
    throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive contains an unsafe entry path");
  }
  return segments.join("/");
}

/**
 * Extracts a gzip-compressed data-directory tar into a new private directory
 * with bounded memory. Only regular files and directories are accepted, and
 * the gzip stream is consumed to its end so a truncated or corrupt archive
 * fails instead of restoring partially. Before anything is created for a
 * header, every new implicit ancestor and the target count against the entry
 * bound, every header against the header bound, and file payload against
 * `maximumBytes`. Compressed input is bounded by size and while it streams,
 * decoded bytes before they are retained, and the zero suffix on its own.
 */
export async function extractDataDirectoryTarGz(
  archivePath: string,
  destination: string,
  options: { maximumBytes: number; limits?: Partial<DataDirectoryTarExtractLimits> },
): Promise<{ bytes: number; directories: number; files: number }> {
  const limits = resolveDataDirectoryTarExtractLimits(options.maximumBytes, options.limits);
  await mkdir(destination, { mode: 0o700 });
  const root = path.resolve(destination);
  const archive = await open(archivePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let inputFailure: LocalBackupTarError | undefined;
  let compressedBytes = 0;
  const source = archive.createReadStream({ autoClose: false });
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      compressedBytes += chunk.length;
      if (compressedBytes > limits.compressedBytes) {
        inputFailure ??= limitExceeded("backup archive compressed input exceeds the restore limit");
        callback(inputFailure);
        return;
      }
      callback(null, chunk);
    },
  });
  const gunzip = createGunzip();
  // Any input failure ends all three streams; a classified limit stays the reported error.
  const stop = (error: Error): void => {
    const reason = inputFailure ?? error;
    if (!source.destroyed) source.destroy();
    if (!meter.destroyed) meter.destroy();
    if (!gunzip.destroyed) gunzip.destroy(reason);
  };
  source.once("error", stop);
  meter.once("error", stop);
  const reader = new ChunkReader(gunzip[Symbol.asyncIterator](), limits.decodedBytes);
  const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  const result = { bytes: 0, directories: 0, files: 0 };
  const createdDirectories = new Set<string>();
  let objects = 0;
  let headers = 0;
  try {
    if ((await archive.stat()).size > limits.compressedBytes) {
      throw limitExceeded("backup archive compressed input exceeds the restore limit");
    }
    source.pipe(meter).pipe(gunzip);
    while (true) {
      const header = await reader.read(BLOCK_SIZE);
      if (!header) throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive ended before its end marker");
      if (header.every((byte) => byte === 0)) {
        await reader.drainEnd(limits.trailingZeroBytes);
        return result;
      }
      headers += 1;
      if (headers > limits.headers) throw limitExceeded("backup archive has more headers than the restore limit");
      if (readOctalField(header, 148, 8) !== headerChecksum(header)) {
        throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive header checksum mismatch");
      }
      const relativePath = safeRelativeArchivePath(header);
      const segments = relativePath.split("/");
      const targetPath = path.resolve(root, ...segments);
      const relativeToRoot = path.relative(root, targetPath);
      if (!relativeToRoot || relativeToRoot === ".." || relativeToRoot.startsWith(`..${path.sep}`)
        || path.isAbsolute(relativeToRoot)) {
        throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive entry escapes the restore directory");
      }
      if (segments.length > limits.depth) throw limitExceeded("backup archive entry is deeper than the restore limit");
      const type = String.fromCharCode(header[156]);
      const size = readOctalField(header, 124, 12);
      const isDirectory = type === "5";
      if (isDirectory) {
        if (size !== 0) throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive directory has a payload");
      } else if (type !== "0" && type !== "\0") {
        throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive contains an unsupported entry type");
      }
      // Archives may omit explicit parents; each implicit ancestor still counts as a created object.
      const missingAncestors: string[] = [];
      for (let index = 1; index < segments.length; index += 1) {
        const ancestor = segments.slice(0, index).join("/");
        if (!createdDirectories.has(ancestor)) missingAncestors.push(ancestor);
      }
      const targetIsNew = !isDirectory || !createdDirectories.has(relativePath);
      if (objects + missingAncestors.length + (targetIsNew ? 1 : 0) > limits.entries) {
        throw limitExceeded("backup archive creates more entries than the restore limit");
      }
      if (!isDirectory) {
        result.bytes += size;
        if (result.bytes > options.maximumBytes) {
          throw limitExceeded("backup archive payload exceeds the restore limit");
        }
      }
      for (const ancestor of missingAncestors) {
        await mkdir(path.join(root, ...ancestor.split("/")), { mode: 0o700 });
        createdDirectories.add(ancestor);
        objects += 1;
      }
      if (isDirectory) {
        if (targetIsNew) {
          await mkdir(targetPath, { mode: 0o700 });
          createdDirectories.add(relativePath);
          objects += 1;
        }
        result.directories += 1;
        continue;
      }
      const target = await open(
        targetPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
        0o600,
      );
      objects += 1;
      try {
        let written = 0;
        while (written < size) {
          const length = Math.min(buffer.length, size - written);
          const chunk = await reader.read(length);
          if (!chunk) throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive entry is truncated");
          let offset = 0;
          while (offset < chunk.length) {
            const { bytesWritten } = await target.write(chunk, offset, chunk.length - offset, written + offset);
            if (bytesWritten <= 0) throw new Error("restore extraction write made no progress");
            offset += bytesWritten;
          }
          written += chunk.length;
        }
      } finally {
        await target.close().catch(() => undefined);
      }
      const padding = paddedSize(size) - size;
      if (padding > 0 && !await reader.read(padding)) {
        throw new LocalBackupTarError("INVALID_ARCHIVE", "backup archive entry padding is truncated");
      }
      result.files += 1;
    }
  } catch (error) {
    throw inputFailure ?? error;
  } finally {
    source.destroy();
    meter.destroy();
    gunzip.destroy();
    await archive.close().catch(() => undefined);
  }
}
