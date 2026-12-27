// Writes a ZIP archive a piece at a time to a sink (a file, or parts of a Blob), so an archive far
// larger than memory can be made: each entry's data is written as it's read, followed by a data
// descriptor with its checksum and size. Entries are stored, not compressed (book files already
// are). No ZIP64: at most 4 GB and 65,535 entries.

import { crc32 } from "./crc32";

export interface ZipSink {
  write(bytes: Uint8Array): void | Promise<void>;
}

const FLAGS = 0x0808; // UTF-8 names, and sizes and CRC in a data descriptor after the data
const LIMIT = 0xffffffff;

export class ZipTooLarge extends Error {
  constructor() {
    super("The backup would be larger than 4 GB, which a ZIP file without ZIP64 can't hold.");
    this.name = "ZipTooLarge";
  }
}

export class ZipStreamWriter {
  private offset = 0;
  private readonly central: Uint8Array[] = [];
  private finished = false;

  constructor(private readonly sink: ZipSink) {}

  /** Bytes written so far. */
  get size(): number {
    return this.offset;
  }

  /** An entry whose data comes from `pieces`, written as they arrive. */
  async add(path: string, pieces: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<void> {
    if (this.finished) throw new Error("ZipStreamWriter: add after finish");
    if (this.central.length >= 0xffff) throw new ZipTooLarge();
    const name = new TextEncoder().encode(path);
    const start = this.offset;

    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, FLAGS, true);
    l.setUint16(8, 0, true); // stored
    l.setUint16(26, name.length, true);
    local.set(name, 30);
    await this.emit(local);

    let crc = 0;
    let size = 0;
    for await (const piece of pieces) {
      if (!piece.length) continue;
      crc = crc32(piece, crc);
      size += piece.length;
      await this.emit(piece);
    }

    const descriptor = new Uint8Array(16);
    const d = new DataView(descriptor.buffer);
    d.setUint32(0, 0x08074b50, true);
    d.setUint32(4, crc, true);
    d.setUint32(8, size, true);
    d.setUint32(12, size, true);
    await this.emit(descriptor);

    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, FLAGS, true);
    c.setUint16(10, 0, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, start, true);
    central.set(name, 46);
    this.central.push(central);
  }

  addBytes(path: string, data: Uint8Array | string): Promise<void> {
    return this.add(path, [typeof data === "string" ? new TextEncoder().encode(data) : data]);
  }

  /** Writes the central directory. Returns the archive's size. */
  async finish(): Promise<number> {
    this.finished = true;
    const start = this.offset;
    for (const entry of this.central) await this.emit(entry);
    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, this.central.length, true);
    e.setUint16(10, this.central.length, true);
    e.setUint32(12, this.offset - start, true);
    e.setUint32(16, start, true);
    await this.emit(end);
    return this.offset;
  }

  private async emit(bytes: Uint8Array): Promise<void> {
    if (this.offset + bytes.length > LIMIT) throw new ZipTooLarge();
    await this.sink.write(bytes);
    this.offset += bytes.length;
  }
}
