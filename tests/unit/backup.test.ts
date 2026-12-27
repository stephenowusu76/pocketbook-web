// Backing up and restoring: real libraries (in a simulated IndexedDB), written to a backup in
// memory, read back, and restored into empty and non-empty libraries.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readAll } from "../../src/engine/source";
import { ZipArchive } from "../../src/engine/zip";
import { writeZip } from "../../src/engine/zipWriter";
import { BackupError, backupFileName, openBackup, restoreBackup, writeBackup, type BackupManifest } from "../../src/library/backup";
import { Library } from "../../src/library/library";
import type { Annotation } from "../../src/reader/annotations";
import { DEFAULT_SETTINGS } from "../../src/reader/settings";
import { closeDB, getAllBooks, getAnnotations, getBook, getCover, getFile, putAnnotation, putBook, updateBookPosition } from "../../src/storage/db";
import { makeLocation } from "../../src/engine/location";

const fixture = (name: string) => new File([readFileSync(join(import.meta.dirname, "../fixtures", name))], name);
const library = () =>
  new Library({
    readPDF: () => Promise.reject(new Error("unused")),
    makeThumbnail: async (bytes) => ({ bytes: bytes.slice(0, 32).buffer, type: "image/jpeg" }),
  });

async function freshLibrary() {
  await closeDB();
  globalThis.indexedDB = new IDBFactory();
}

/** A backup of the current library, as a Blob. */
async function backup(settings = DEFAULT_SETTINGS): Promise<Blob> {
  const parts: Uint8Array[] = [];
  await writeBackup({ write: (b) => void parts.push(b.slice()) }, { settings, now: 1234 });
  return new Blob(parts as Uint8Array<ArrayBuffer>[]);
}

const note = (bookID: string, over: Partial<Annotation> = {}): Annotation => ({
  id: crypto.randomUUID(),
  bookID,
  kind: "bookmark",
  createdAt: 1,
  spineIndex: 2,
  anchor: "0/1:0",
  text: "a bookmark",
  chapterTitle: "Chapter",
  progression: 0.1,
  ...over,
});

beforeEach(freshLibrary);

describe("backing up", () => {
  it("writes every book, cover, bookmark and highlight, and the settings, but no passwords", async () => {
    const alice = (await library().importBook(fixture("alice-epub3.epub"))).record;
    const wells = (await library().importBook(fixture("time-machine-epub3.epub"))).record;
    await putBook({ ...wells, pdfPassword: "secret" }); // as if remembered (a PDF's, normally)
    await putAnnotation(note(alice.id));
    await putAnnotation(note(alice.id, { kind: "highlight", endAnchor: "0/1:5", text: "Alice" }));

    const file = await backup({ ...DEFAULT_SETTINGS, theme: "sepia" });
    const archive = await ZipArchive.open(file);
    const manifest = JSON.parse(await archive.readText("pocketbook-backup.json")) as BackupManifest;
    expect(manifest.format).toBe("pocketbook-backup");
    expect(manifest.createdAt).toBe(1234);
    expect(manifest.books.map((b) => b.title).sort()).toEqual(["Alice's Adventures in Wonderland", "The Time Machine"]);
    expect(manifest.books.some((b) => "pdfPassword" in b)).toBe(false);
    expect(manifest.annotations).toHaveLength(2);
    expect(manifest.settings?.theme).toBe("sepia");
    // The book files are stored byte for byte.
    const stored = await readAll((await getFile(alice.id))!);
    expect(Buffer.compare(await archive.read(`books/${alice.id}.epub`), stored)).toBe(0);
    expect(archive.has(`covers/${alice.id}.jpg`)).toBe(true);
  });

  it("names backups by date", () => {
    expect(backupFileName(new Date(2026, 11, 7))).toBe("PocketBook Backup 2026-12-07.zip");
  });
});

describe("restoring", () => {
  it("restores everything into an empty library", async () => {
    const alice = (await library().importBook(fixture("alice-epub3.epub"))).record;
    await updateBookPosition(alice.id, { location: makeLocation(5, 0.5, undefined, "0/3:1"), progression: 0.4, lastOpenedAt: 99 });
    await putAnnotation(note(alice.id));
    const original = await readAll((await getFile(alice.id))!);
    const file = await backup();

    await freshLibrary();
    const opened = await openBackup(file);
    expect(opened.alreadyHere).toBe(0);
    const summary = await restoreBackup(opened);
    expect(summary).toMatchObject({ added: 1, alreadyHere: 0, damaged: [], annotations: 1 });
    expect(summary.settings).toEqual(DEFAULT_SETTINGS);

    const [restored] = await getAllBooks();
    expect(restored.id).toBe(alice.id);
    expect(restored.title).toBe("Alice's Adventures in Wonderland");
    expect(restored.location).toEqual(makeLocation(5, 0.5, undefined, "0/3:1"));
    expect(restored.progression).toBe(0.4);
    expect(Buffer.compare(await readAll((await getFile(alice.id))!), original)).toBe(0);
    expect((await getCover(alice.id))?.type).toBe("image/jpeg");
    expect(await getAnnotations(alice.id)).toHaveLength(1);
  });

  it("restoring twice adds nothing twice", async () => {
    const alice = (await library().importBook(fixture("alice-epub3.epub"))).record;
    await putAnnotation(note(alice.id));
    const file = await backup();
    const summary = await restoreBackup(await openBackup(file)); // into the same library
    expect(summary).toMatchObject({ added: 0, alreadyHere: 1, annotations: 0 });
    expect(await getAllBooks()).toHaveLength(1);
    expect(await getAnnotations(alice.id)).toHaveLength(1);
  });

  it("merges into a library that has the book: newer position wins, missing bookmarks are added", async () => {
    const alice = (await library().importBook(fixture("alice-epub3.epub"))).record;
    await updateBookPosition(alice.id, { location: makeLocation(7), progression: 0.7, lastOpenedAt: 200 });
    const fromBackup = note(alice.id, { text: "from the backup" });
    await putAnnotation(fromBackup);
    const file = await backup();

    // The same book, added again on "another device": an older position, no bookmarks.
    await freshLibrary();
    const again = (await library().importBook(fixture("alice-epub3.epub"))).record;
    await updateBookPosition(again.id, { location: makeLocation(1), progression: 0.1, lastOpenedAt: 100 });
    const summary = await restoreBackup(await openBackup(file));
    expect(summary).toMatchObject({ added: 0, alreadyHere: 1, annotations: 1 });
    const merged = (await getBook(again.id))!;
    expect(merged.location?.spineIndex).toBe(7);
    expect((await getAnnotations(again.id)).map((a) => a.text)).toEqual(["from the backup"]);
  });

  it("gives a restored book a new id if its id is taken by another book, and its bookmarks follow", async () => {
    const alice = (await library().importBook(fixture("alice-epub3.epub"))).record;
    await putAnnotation(note(alice.id));
    const file = await backup();

    await freshLibrary();
    const other = (await library().importBook(fixture("frankenstein-epub3.epub"))).record;
    await putBook({ ...other, id: alice.id }); // a different book using the same id
    const summary = await restoreBackup(await openBackup(file), { newID: () => "new-id" });
    expect(summary.added).toBe(1);
    expect((await getBook("new-id"))?.title).toBe("Alice's Adventures in Wonderland");
    expect(await getAnnotations("new-id")).toHaveLength(1);
    expect((await getBook(alice.id))?.title).toMatch(/Frankenstein/);
  });

  it("skips a damaged book (checksum mismatch) and restores the rest", async () => {
    const alice = (await library().importBook(fixture("alice-epub3.epub"))).record;
    await library().importBook(fixture("time-machine-epub3.epub"));
    const bytes = new Uint8Array(await (await backup()).arrayBuffer());
    // Flip a byte in the middle of Alice's stored file.
    const archive = await ZipArchive.open(bytes);
    const [start, end] = await archive.storedRange(archive.entry(`books/${alice.id}.epub`)!);
    bytes[Math.floor((start + end) / 2)] ^= 0xff;

    await freshLibrary();
    const summary = await restoreBackup(await openBackup(new Blob([bytes])));
    expect(summary.added).toBe(1);
    expect(summary.damaged).toEqual(["Alice's Adventures in Wonderland"]);
    expect((await getAllBooks()).map((b) => b.title)).toEqual(["The Time Machine"]);
  });

  it("refuses files that aren't backups, and backups from a newer version", async () => {
    const kind = async (blob: Blob) => openBackup(blob).then(() => "opened", (e) => (e instanceof BackupError ? e.message : `other: ${e}`));
    expect(await kind(new Blob(["hello"]))).toBe("This file isn't a PocketBook backup.");
    expect(await kind(new Blob([await writeZip([{ path: "readme.txt", data: "x" }])]))).toBe("This file isn't a PocketBook backup.");
    expect(await kind(new Blob([await writeZip([{ path: "pocketbook-backup.json", data: "{not json" }])]))).toMatch(/damaged/);
    const future = JSON.stringify({ format: "pocketbook-backup", version: 99, createdAt: 0, books: [], annotations: [] });
    expect(await kind(new Blob([await writeZip([{ path: "pocketbook-backup.json", data: future }])]))).toMatch(/newer version/);
  });
});
