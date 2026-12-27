// A minimal, read-only ZIP reader: enough for EPUBs and nothing more. Port of
// local_epub/EPUBCore/Sources/EPUBCore/Zip/ZipArchive.swift.
//
// - Reads the central directory once, then decompresses entries on demand from a ByteSource (a
//   Blob, bytes in memory, or a book's chunks in IndexedDB), so a large book is never read whole.
// - Supports stored (0) and deflate (8), which is all the EPUB spec allows. Deflate uses the
//   browser's own DecompressionStream("deflate-raw"): no library.
// - Verifies every entry's size and CRC-32, and refuses entries larger than `maxEntrySize`, so zip
//   bombs and corrupt files fail cleanly. Inflating stops as soon as an entry outgrows its header.
// - Doesn't support ZIP64, multi-disk archives or ZIP encryption.

import { crc32 } from "./crc32";
import { EPUBError } from "./errors";
import { rangeStream, toSource, type ByteSource } from "./source";

export interface ZipEntry {
  readonly path: string;
  readonly compressionMethod: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly crc32: number;
  readonly flags: number;
  readonly localHeaderOffset: number;
}

export interface ZipLimits {
  maxEntryCount: number;
  maxEntrySize: number;
}

export const defaultLimits: ZipLimits = { maxEntryCount: 65_535, maxEntrySize: 256 * 1024 * 1024 };

const EOCD_SIZE = 22;
const MAX_COMMENT = 0xffff;

export class ZipArchive {
  private readonly index = new Map<string, ZipEntry>();

  private constructor(
    private readonly source: ByteSource,
    readonly entries: readonly ZipEntry[],
    private readonly limits: ZipLimits,
  ) {
    for (const entry of entries) {
      if (!this.index.has(entry.path)) this.index.set(entry.path, entry);
    }
  }

  static async open(input: ByteSource | Blob | Uint8Array, limits: ZipLimits = defaultLimits): Promise<ZipArchive> {
    const source = toSource(input);
    const entries = await readCentralDirectory(source, limits);
    return new ZipArchive(source, entries, limits);
  }

  entry(path: string): ZipEntry | undefined {
    return this.index.get(path);
  }

  has(path: string): boolean {
    return this.index.has(path);
  }

  /** Decompressed contents of the file at `path`. */
  async read(path: string): Promise<Uint8Array> {
    const entry = this.entry(path);
    if (!entry) throw new EPUBError("missingEntry", path);
    return this.readEntry(entry);
  }

  async readText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.read(path));
  }

  /** Decompressed contents of `entry`, verified against its size and CRC-32. */
  async readEntry(entry: ZipEntry): Promise<Uint8Array> {
    if (entry.flags & 0x1) throw new EPUBError("encryptedEntry", entry.path);
    if (entry.uncompressedSize > this.limits.maxEntrySize) {
      throw new EPUBError("entryTooLarge", `${entry.path}, ${entry.uncompressedSize} bytes`);
    }

    const [start, end] = await this.compressedRange(entry);
    let output: Uint8Array;
    switch (entry.compressionMethod) {
      case 0:
        output = await this.source.read(start, end);
        break;
      case 8:
        output = await inflate(this.source, start, end, entry.uncompressedSize, entry.path);
        break;
      default:
        throw new EPUBError("unsupportedArchive", `compression method ${entry.compressionMethod} in ${entry.path}`);
    }

    if (output.length !== entry.uncompressedSize) {
      throw new EPUBError("corruptArchive", `size mismatch in ${entry.path}`);
    }
    if (crc32(output) !== entry.crc32) {
      throw new EPUBError("corruptArchive", `checksum mismatch in ${entry.path}`);
    }
    return output;
  }

  /** Where a stored (uncompressed) entry's data is in the archive, so it can be copied out as a
   *  slice of the archive without being read into memory. */
  async storedRange(entry: ZipEntry): Promise<[number, number]> {
    if (entry.compressionMethod !== 0) throw new EPUBError("unsupportedArchive", `${entry.path} is compressed`);
    if (entry.flags & 0x1) throw new EPUBError("encryptedEntry", entry.path);
    return this.compressedRange(entry);
  }

  /** Byte range of the entry's (still compressed) data inside the archive. */
  private async compressedRange(entry: ZipEntry): Promise<[number, number]> {
    const at = entry.localHeaderOffset;
    const header = await this.source.read(at, at + 30);
    if (header.length < 30 || le32(header, 0) !== 0x04034b50) {
      throw new EPUBError("corruptArchive", `bad local header for ${entry.path}`);
    }
    const start = at + 30 + le16(header, 26) + le16(header, 28);
    const end = start + entry.compressedSize;
    if (end > this.source.size) throw new EPUBError("corruptArchive", `truncated data for ${entry.path}`);
    return [start, end];
  }
}

async function readCentralDirectory(source: ByteSource, limits: ZipLimits): Promise<ZipEntry[]> {
  if (source.size < EOCD_SIZE) throw new EPUBError("notAZip");

  // The end-of-central-directory record is in the last 22 bytes, plus up to 64 KB of comment.
  const tailStart = Math.max(0, source.size - EOCD_SIZE - MAX_COMMENT);
  const tail = await source.read(tailStart, source.size);
  let eocd = -1;
  for (let i = tail.length - EOCD_SIZE; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new EPUBError("notAZip");

  const diskNumber = le16(tail, eocd + 4);
  const cdDisk = le16(tail, eocd + 6);
  const entriesOnDisk = le16(tail, eocd + 8);
  const totalEntries = le16(tail, eocd + 10);
  const cdSize = le32(tail, eocd + 12);
  const cdOffset = le32(tail, eocd + 16);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new EPUBError("unsupportedArchive", "ZIP64");
  }
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new EPUBError("unsupportedArchive", "multi-disk archive");
  }
  if (totalEntries > limits.maxEntryCount) {
    throw new EPUBError("unsupportedArchive", `too many files (${totalEntries})`);
  }
  const eocdOffset = tailStart + eocd;
  if (cdOffset + cdSize > eocdOffset) throw new EPUBError("corruptArchive", "central directory out of bounds");

  const cd = await source.read(cdOffset, cdOffset + cdSize);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < totalEntries; n++) {
    if (p + 46 > cd.length || le32(cd, p) !== 0x02014b50) {
      throw new EPUBError("corruptArchive", "bad central directory entry");
    }
    const flags = le16(cd, p + 8);
    const nameLength = le16(cd, p + 28);
    const nameEnd = p + 46 + nameLength;
    if (nameEnd > cd.length) throw new EPUBError("corruptArchive", "bad file name");
    entries.push({
      path: decodeName(cd.subarray(p + 46, nameEnd)),
      flags,
      compressionMethod: le16(cd, p + 10),
      crc32: le32(cd, p + 16),
      compressedSize: le32(cd, p + 20),
      uncompressedSize: le32(cd, p + 24),
      localHeaderOffset: le32(cd, p + 42),
    });
    p = nameEnd + le16(cd, p + 30) + le16(cd, p + 32);
  }
  return entries;
}

/**
 * Raw DEFLATE (RFC 1951). Stops reading as soon as the output passes `expectedSize`, so an entry
 * that lies about its size can't inflate into memory.
 */
async function inflate(source: ByteSource, start: number, end: number, expectedSize: number, path: string): Promise<Uint8Array> {
  if (expectedSize === 0) return new Uint8Array(0);
  if (end <= start) throw new EPUBError("corruptArchive", `empty data for ${path}`);

  const output = new Uint8Array(expectedSize);
  let written = 0;
  const reader = (rangeStream(source, start, end) as ReadableStream<BufferSource>).pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (written + value.length > expectedSize) {
        throw new EPUBError("corruptArchive", `${path} is larger than its header says`);
      }
      output.set(value, written);
      written += value.length;
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    if (error instanceof EPUBError) throw error;
    throw new EPUBError("corruptArchive", `could not decompress ${path}`);
  }
  if (written !== expectedSize) throw new EPUBError("corruptArchive", `could not decompress ${path}`);
  return output;
}

/**
 * ZIP names are UTF-8 when flag bit 11 is set. Many EPUB tools write UTF-8 without setting it, so
 * try UTF-8 first and fall back to Latin-1 (close enough to CP437 for paths).
 */
function decodeName(name: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(name);
  } catch {
    return new TextDecoder("latin1").decode(name);
  }
}

function le16(b: Uint8Array, at: number): number {
  return at + 2 <= b.length ? b[at] | (b[at + 1] << 8) : 0;
}

function le32(b: Uint8Array, at: number): number {
  return at + 4 <= b.length ? (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0 : 0;
}
