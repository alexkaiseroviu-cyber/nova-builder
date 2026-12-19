import { deflateRawSync, inflateRawSync } from "node:zlib";
import { mkdirSync, lstatSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface ZipEntryInput {
  path: string;
  data: Buffer | string;
}

export interface ZipEntryOutput {
  path: string;
  data: Buffer;
}

export class ZipSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipSecurityError";
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function validateZipEntryPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0")) {
    throw new ZipSecurityError("ZIP entry path is empty or contains NUL byte.");
  }
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.includes("..")
  ) {
    throw new ZipSecurityError(`Unsafe ZIP entry path rejected: "${rawPath}"`);
  }
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === "." || s === "..")) {
    throw new ZipSecurityError(`Invalid ZIP entry path segments: "${rawPath}"`);
  }
  return segments.join("/");
}

/**
 * Creates a standards-compliant PKZIP archive (DEFLATE method 8) with
 * deterministic DOS timestamps and strict path validation.
 */
export function createZipBuffer(entries: readonly ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  // Deterministic DOS timestamp: 2026-01-01 00:00:00
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const entry of entries) {
    const safePath = validateZipEntryPath(entry.path);
    const nameBuf = Buffer.from(safePath, "utf8");
    const rawData =
      typeof entry.data === "string"
        ? Buffer.from(entry.data, "utf8")
        : entry.data;
    const compressed = deflateRawSync(rawData, { level: 6 });
    const crc = crc32(rawData);

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // DEFLATE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // DEFLATE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // disk
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/**
 * Parses a ZIP buffer safely, verifying entry paths and CRC32 checksums.
 */
export function readZipBuffer(
  zipBuffer: Buffer,
  options?: { maxEntries?: number; maxTotalBytes?: number }
): ZipEntryOutput[] {
  const maxEntries = options?.maxEntries ?? 5000;
  const maxTotalBytes = options?.maxTotalBytes ?? 100 * 1024 * 1024;

  // Locate EOCD
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= Math.max(0, zipBuffer.length - 65557); i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new ZipSecurityError("Invalid ZIP archive: missing EOCD signature.");
  }

  const entryCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  if (entryCount > maxEntries) {
    throw new ZipSecurityError(`ZIP archive exceeds max entry limit (${maxEntries}).`);
  }

  const outputs: ZipEntryOutput[] = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ZipSecurityError("Corrupted ZIP central directory entry.");
    }
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const externalAttr = zipBuffer.readUInt32LE(cursor + 38);
    const localOffset = zipBuffer.readUInt32LE(cursor + 42);

    // Reject UNIX symlinks (mode 0120000 in upper 16 bits of external attributes)
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new ZipSecurityError("ZIP archive contains a forbidden symlink entry.");
    }

    const rawName = zipBuffer
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith("/")) continue; // directory entry
    const safePath = validateZipEntryPath(rawName);

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxTotalBytes) {
      throw new ZipSecurityError("ZIP archive exceeds safe uncompressed size limit.");
    }

    if (zipBuffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new ZipSecurityError("Corrupted ZIP local file header.");
    }
    const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressedSlice = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressedSlice);
    } else if (method === 8) {
      data = inflateRawSync(compressedSlice);
    } else {
      throw new ZipSecurityError(`Unsupported ZIP compression method: ${method}`);
    }

    if (crc32(data) !== expectedCrc) {
      throw new ZipSecurityError(`CRC32 mismatch for ZIP entry "${safePath}".`);
    }

    outputs.push({ path: safePath, data });
  }

  return outputs;
}

/**
 * Safely extracts a ZIP archive to targetDir, preventing path traversal and symlinks.
 */
export function extractZipSafely(zipBuffer: Buffer, targetDir: string): string[] {
  const root = path.resolve(targetDir);
  mkdirSync(root, { recursive: true });
  const entries = readZipBuffer(zipBuffer);
  const written: string[] = [];

  for (const entry of entries) {
    const dest = path.resolve(root, entry.path);
    if (!dest.startsWith(root + path.sep)) {
      throw new ZipSecurityError(`ZIP extraction path escape blocked: "${entry.path}"`);
    }
    const parentDir = path.dirname(dest);
    mkdirSync(parentDir, { recursive: true });

    // Check symlink along target
    try {
      if (lstatSync(dest).isSymbolicLink()) {
        throw new ZipSecurityError(`Refusing to overwrite symlink at "${entry.path}".`);
      }
    } catch (err) {
      if (err instanceof ZipSecurityError) throw err;
    }

    writeFileSync(dest, entry.data);
    written.push(entry.path);
  }
  return written;
}
