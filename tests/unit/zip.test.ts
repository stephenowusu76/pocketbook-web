import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { crc32 } from "../../src/engine/crc32";
import { EPUBError } from "../../src/engine/errors";
import { ZipArchive } from "../../src/engine/zip";
import { writeZip } from "../../src/engine/zipWriter";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "../fixtures", name)));
const books = ["alice-epub2.epub", "alice-epub3.epub", "frankenstein-epub3.epub", "time-machine-epub3.epub"];

describe("ZipArchive on real books", () => {
  it.each(books)("reads every entry of %s with matching CRCs", async (name) => {
    const archive = await ZipArchive.open(new Blob([fixture(name)]));
    expect(archive.has("META-INF/container.xml")).toBe(true);
    expect(await archive.readText("mimetype")).toBe("application/epub+zip");
    for (const entry of archive.entries) {
      if (entry.path.endsWith("/")) continue;
      const data = await archive.readEntry(entry);
      expect(data.length).toBe(entry.uncompressedSize);
    }
  });

  it("reads from a Uint8Array as well as a Blob", async () => {
    const archive = await ZipArchive.open(fixture("alice-epub3.epub"));
    expect(await archive.readText("META-INF/container.xml")).toContain("rootfile");
  });
});

describe("ZipArchive round trip with the writer", () => {
  it("reads back stored and deflated entries, including UTF-8 names", async () => {
    const zip = await writeZip([
      { path: "mimetype", data: "application/epub+zip" },
      { path: "OEBPS/Ünïcode chapter.xhtml", data: "<p>héllo</p>".repeat(100), deflate: true },
      { path: "empty.txt", data: "" },
    ]);
    const archive = await ZipArchive.open(zip);
    expect(archive.entries.map((e) => e.path)).toEqual(["mimetype", "OEBPS/Ünïcode chapter.xhtml", "empty.txt"]);
    expect(archive.entry("OEBPS/Ünïcode chapter.xhtml")?.compressionMethod).toBe(8);
    expect(await archive.readText("OEBPS/Ünïcode chapter.xhtml")).toBe("<p>héllo</p>".repeat(100));
    expect(await archive.readText("empty.txt")).toBe("");
  });
});

describe("ZipArchive on hostile input", () => {
  const kind = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(EPUBError);
      return (error as EPUBError).kind;
    }
    return "no error";
  };

  it("rejects things that aren't ZIPs", async () => {
    expect(await kind(ZipArchive.open(new Uint8Array(0)))).toBe("notAZip");
    expect(await kind(ZipArchive.open(new Uint8Array(100)))).toBe("notAZip");
    expect(await kind(ZipArchive.open(new TextEncoder().encode("%PDF-1.7 ".repeat(50))))).toBe("notAZip");
  });

  it("reports a missing entry", async () => {
    const archive = await ZipArchive.open(await writeZip([{ path: "a", data: "x" }]));
    expect(await kind(archive.read("b"))).toBe("missingEntry");
  });

  it("refuses a zip bomb: an entry whose real size is far larger than it claims", async () => {
    // 64 MB of zeros deflates to ~64 KB; the header claims 1 KB.
    const huge = new Uint8Array(64 * 1024 * 1024);
    const zip = await patchedZip(huge, (view, offsets) => {
      view.setUint32(offsets.localSizes + 4, 1024, true);
      view.setUint32(offsets.centralSizes + 4, 1024, true);
    });
    const archive = await ZipArchive.open(zip);
    expect(await kind(archive.read("bomb.bin"))).toBe("corruptArchive");
  });

  it("refuses an entry over the size limit without inflating it", async () => {
    const archive = await ZipArchive.open(await writeZip([{ path: "big", data: new Uint8Array(2048), deflate: true }]), {
      maxEntryCount: 10,
      maxEntrySize: 1024,
    });
    expect(await kind(archive.read("big"))).toBe("entryTooLarge");
  });

  it("refuses too many entries", async () => {
    const zip = await writeZip(Array.from({ length: 5 }, (_, i) => ({ path: `f${i}`, data: "x" })));
    expect(await kind(ZipArchive.open(zip, { maxEntryCount: 4, maxEntrySize: 100 }))).toBe("unsupportedArchive");
  });

  it("catches a corrupted entry by its checksum", async () => {
    const zip = await writeZip([{ path: "a.txt", data: "hello world" }]);
    zip[30 + "a.txt".length] ^= 0xff; // flip the first data byte
    const archive = await ZipArchive.open(zip);
    expect(await kind(archive.read("a.txt"))).toBe("corruptArchive");
  });

  it("catches a truncated file", async () => {
    const zip = await writeZip([{ path: "a.txt", data: "hello world".repeat(100), deflate: true }]);
    const archive = await ZipArchive.open(zip);
    const cut = await ZipArchive.open(zip.slice(0, 40)).catch((e) => e);
    expect(cut).toBeInstanceOf(EPUBError);
    expect(archive.entries).toHaveLength(1);
  });

  it("refuses encrypted entries", async () => {
    const zip = await writeZip([{ path: "secret", data: "x" }]);
    const cd = findSignature(zip, 0x02014b50);
    new DataView(zip.buffer).setUint16(cd + 8, 0x801, true);
    const archive = await ZipArchive.open(zip);
    expect(await kind(archive.read("secret"))).toBe("encryptedEntry");
  });

  it("never throws anything but EPUBError on random corruption (seeded fuzz)", async () => {
    const original = fixture("alice-epub3.epub");
    let seed = 1;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let round = 0; round < 40; round++) {
      const bytes = original.slice();
      for (let i = 0; i < 20; i++) bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256);
      const sliced = round % 5 === 0 ? bytes.slice(0, Math.floor(random() * bytes.length)) : bytes;
      try {
        const archive = await ZipArchive.open(sliced);
        for (const entry of archive.entries.slice(0, 30)) {
          await archive.readEntry(entry).catch((error) => {
            if (!(error instanceof EPUBError)) throw error;
          });
        }
      } catch (error) {
        expect(error).toBeInstanceOf(EPUBError);
      }
    }
  }, 30_000);
});

describe("crc32", () => {
  it("matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});

/** A one-entry deflated ZIP built by hand, with a hook to falsify its headers. */
async function patchedZip(
  data: Uint8Array,
  patch: (view: DataView, offsets: { localSizes: number; centralSizes: number }) => void,
): Promise<Uint8Array> {
  const zip = await writeZip([{ path: "bomb.bin", data: new Uint8Array(1), deflate: true }]);
  // Rebuild with the real compressed body and true sizes, then lie in the headers.
  const body = new Uint8Array(deflateRawSync(data));
  const name = "bomb.bin";
  const local = zip.slice(0, 30 + name.length);
  const centralStart = findSignature(zip, 0x02014b50);
  const central = zip.slice(centralStart, centralStart + 46 + name.length);
  const out = new Uint8Array(local.length + body.length + central.length + 22);
  const view = new DataView(out.buffer);
  out.set(local, 0);
  out.set(body, local.length);
  out.set(central, local.length + body.length);
  const cdAt = local.length + body.length;
  view.setUint32(18, body.length, true);
  view.setUint32(22, data.length, true);
  view.setUint32(cdAt + 20, body.length, true);
  view.setUint32(cdAt + 24, data.length, true);
  view.setUint32(cdAt + 16, crc32(data), true);
  view.setUint32(14, crc32(data), true);
  const end = cdAt + central.length;
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 8, 1, true);
  view.setUint16(end + 10, 1, true);
  view.setUint32(end + 12, central.length, true);
  view.setUint32(end + 16, cdAt, true);
  // Offsets of the (compressed, uncompressed) size pairs.
  patch(view, { localSizes: 18, centralSizes: cdAt + 20 });
  return out;
}

function findSignature(bytes: Uint8Array, signature: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  for (let i = 0; i + 4 <= bytes.length; i++) if (view.getUint32(i, true) === signature) return i;
  throw new Error("signature not found");
}
