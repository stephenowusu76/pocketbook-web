import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { ZipArchive } from "../../src/engine/zip";
import { readAll } from "../../src/engine/source";
import { CHUNK_SIZE, closeDB, deleteFile, getFile, putFile } from "../../src/storage/db";

function pattern(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >> 8)) & 0xff;
  return bytes;
}

describe("chunked file storage", () => {
  it("round-trips a file spanning several chunks, over a fresh connection", async () => {
    const bytes = pattern(CHUNK_SIZE * 2 + 12345);
    await putFile("a", new Blob([bytes]));
    await closeDB();
    const stored = await getFile("a");
    expect(stored?.size).toBe(bytes.length);
    expect(Buffer.compare(await readAll(stored!), bytes)).toBe(0);
  });

  it("reads arbitrary ranges, including across chunk boundaries and past the end", async () => {
    const bytes = pattern(CHUNK_SIZE * 3 + 7);
    await putFile("b", new Blob([bytes]));
    const stored = (await getFile("b"))!;
    const ranges: [number, number][] = [
      [0, 10],
      [CHUNK_SIZE - 5, CHUNK_SIZE + 5],
      [CHUNK_SIZE - 1, CHUNK_SIZE * 2 + 1],
      [CHUNK_SIZE * 3, CHUNK_SIZE * 3 + 100],
      [5, 5],
      [-10, 3],
    ];
    for (const [start, end] of ranges) {
      const expected = bytes.subarray(Math.max(0, start), Math.min(bytes.length, end));
      expect(Buffer.compare(await stored.read(start, end), expected), `${start}..${end}`).toBe(0);
    }
  });

  it("replaces a file and deletes cleanly", async () => {
    await putFile("c", new Blob([pattern(CHUNK_SIZE * 2)]));
    await putFile("c", new Blob([pattern(10)]));
    expect((await getFile("c"))?.size).toBe(10);
    expect((await readAll((await getFile("c"))!)).length).toBe(10);
    await deleteFile("c");
    expect(await getFile("c")).toBeUndefined();
  });

  it("stores empty files", async () => {
    await putFile("empty", new Blob([]));
    const stored = (await getFile("empty"))!;
    expect(stored.size).toBe(0);
    expect((await readAll(stored)).length).toBe(0);
  });

  it("serves a real book to the ZIP reader straight from storage", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const epub = readFileSync(join(import.meta.dirname, "../fixtures/frankenstein-epub3.epub"));
    await putFile("book", new Blob([epub]));
    const archive = await ZipArchive.open((await getFile("book"))!);
    expect(await archive.readText("mimetype")).toBe("application/epub+zip");
    for (const entry of archive.entries) await archive.readEntry(entry);
  });
});
