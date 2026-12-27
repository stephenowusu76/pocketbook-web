// Test helpers. Port of the native app's EPUBCore/Tests/EPUBCoreTests/TestSupport.swift.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "../../src/engine/crc32";
import { writeZip } from "../../src/engine/zipWriter";

export const FIXTURES = ["alice-epub3", "alice-epub2", "time-machine-epub3", "frankenstein-epub3"] as const;

export function fixture(name: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(readFileSync(join(import.meta.dirname, "../fixtures", `${name}.epub`)));
}

/** A ZIP of stored (uncompressed) text files. */
export function testZip(files: [string, string][]): Promise<Uint8Array<ArrayBuffer>> {
  return writeZip(files.map(([path, data]) => ({ path, data })));
}

/** Small EPUBs built in memory for edge-case tests. */
export const SyntheticEPUB = {
  chapter: `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><p>Hello</p></body></html>`,

  container(opfPath: string): string {
    return `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;
  },

  opf({
    version = "3.0",
    metadata = "<dc:title>Test Book</dc:title><dc:creator>Ann Author</dc:creator><dc:language>en</dc:language>",
    manifest,
    spine,
    spineAttributes = "",
  }: { version?: string; metadata?: string; manifest: string; spine: string; spineAttributes?: string }): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata}</metadata>
  <manifest>${manifest}</manifest>
  <spine ${spineAttributes}>${spine}</spine>
</package>`;
  },

  /** mimetype + container.xml (unless `container` is false) + the OPF + extra files. */
  make({
    opf,
    opfPath = "OEBPS/content.opf",
    files = [],
    container = true,
  }: {
    opf: string;
    opfPath?: string;
    files?: [string, string][];
    container?: boolean;
  }): Promise<Uint8Array<ArrayBuffer>> {
    const all: [string, string][] = [["mimetype", "application/epub+zip"]];
    if (container) all.push(["META-INF/container.xml", SyntheticEPUB.container(opfPath)]);
    all.push([opfPath, opf], ...files);
    return testZip(all);
  },

  /** A one-chapter EPUB 3 with a nav document. */
  simple({ nav, extraFiles = [] }: { nav?: string; extraFiles?: [string, string][] } = {}): Promise<Uint8Array<ArrayBuffer>> {
    const navDoc =
      nav ??
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
  <nav epub:type="toc"><ol><li><a href="ch1.xhtml">One</a></li></ol></nav>
</body></html>`;
    return SyntheticEPUB.make({
      opf: SyntheticEPUB.opf({
        manifest: `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>`,
        spine: `<itemref idref="ch1"/>`,
      }),
      files: [["OEBPS/nav.xhtml", navDoc], ["OEBPS/ch1.xhtml", SyntheticEPUB.chapter], ...extraFiles],
    });
  },

  /** A one-chapter EPUB whose chapter is `xhtml`, as written. */
  withChapter(xhtml: string): Promise<Uint8Array<ArrayBuffer>> {
    return SyntheticEPUB.make({
      opf: SyntheticEPUB.opf({
        manifest: `<item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>`,
        spine: `<itemref idref="c"/>`,
      }),
      files: [["OEBPS/c.xhtml", xhtml]],
    });
  },

  /** A one-chapter EPUB whose chapter body is `body`. */
  withBody(body: string): Promise<Uint8Array<ArrayBuffer>> {
    return SyntheticEPUB.withChapter(`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`);
  },
};

export interface RawEntry {
  path: string;
  method: number;
  payload: Uint8Array;
  crc: number;
  declaredSize: number;
}

/** A ZIP whose headers say whatever the test wants. */
export function rawZip(entries: RawEntry[]): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.path);
    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(8, entry.method, true);
    l.setUint32(14, entry.crc, true);
    l.setUint32(18, entry.payload.length, true);
    l.setUint32(22, entry.declaredSize, true);
    l.setUint16(26, name.length, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(10, entry.method, true);
    c.setUint32(16, entry.crc, true);
    c.setUint32(20, entry.payload.length, true);
    c.setUint32(24, entry.declaredSize, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);

    parts.push(local, entry.payload);
    centrals.push(central);
    offset += local.length + entry.payload.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, cdSize, true);
  e.setUint32(16, offset, true);
  const all = [...parts, ...centrals, end];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export { crc32 };

/** Mulberry32: a tiny deterministic generator, so any failure can be reproduced exactly. */
export class SeededRandom {
  constructor(private state: number) {}

  next(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** An integer in [min, max]. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(): boolean {
    return this.next() < 0.5;
  }
}
