import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { crc32 } from "../../src/engine/crc32";
import { ZipArchive } from "../../src/engine/zip";
import { ZipStreamWriter } from "../../src/engine/zipStream";

async function write(build: (w: ZipStreamWriter) => Promise<void>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const writer = new ZipStreamWriter({ write: (b) => void parts.push(b.slice()) });
  await build(writer);
  const size = await writer.finish();
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe("crc32 continued over pieces", () => {
  it("equals the checksum of the whole", () => {
    const data = randomBytes(10_000);
    expect(crc32(data.subarray(3000), crc32(data.subarray(0, 3000)))).toBe(crc32(data));
  });
});

describe("ZipStreamWriter", () => {
  it("writes entries, from pieces, that the reader reads back and verifies", async () => {
    const big = randomBytes(3 * 1024 * 1024 + 5);
    const zip = await write(async (w) => {
      await w.addBytes("manifest.json", '{"ok":true}');
      await w.add(
        "books/big.bin",
        (async function* () {
          for (let at = 0; at < big.length; at += 1024 * 1024) yield big.subarray(at, at + 1024 * 1024);
        })(),
      );
      await w.addBytes("empty", new Uint8Array(0));
      await w.addBytes("Ünïcode name.txt", "héllo");
    });
    const archive = await ZipArchive.open(zip);
    expect(archive.entries.map((e) => e.path)).toEqual(["manifest.json", "books/big.bin", "empty", "Ünïcode name.txt"]);
    expect(await archive.readText("manifest.json")).toBe('{"ok":true}');
    expect(Buffer.compare(await archive.read("books/big.bin"), big)).toBe(0);
    expect(await archive.readText("empty")).toBe("");
    expect(await archive.readText("Ünïcode name.txt")).toBe("héllo");

    // A stored entry can be sliced straight out of the archive.
    const [start, end] = await archive.storedRange(archive.entry("books/big.bin")!);
    expect(Buffer.compare(zip.subarray(start, end), big)).toBe(0);
  });

  it("refuses to add after finishing", async () => {
    const writer = new ZipStreamWriter({ write: () => {} });
    await writer.finish();
    await expect(writer.addBytes("x", "y")).rejects.toThrow();
  });
});
