// Ports of the native app's LibraryTests.swift and the import half of PDFTests.swift, on real
// files: EPUB fixtures, and PDFs opened by PDF.js (its Node build) in tests/fixtures.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Book } from "../../src/engine/book";
import { readAll } from "../../src/engine/source";
import { EPUBError } from "../../src/engine/errors";
import { ImportProblem, Library, type Platform } from "../../src/library/library";
import {
  accessibilitySummary,
  authorLine,
  detectFormat,
  matchesSearch,
  pdfTitle,
  readingStatus,
  sortBooks,
  type BookRecord,
} from "../../src/library/model";
import { readPDFInfo } from "../../src/library/pdfInfo";
import { closeDB, getAllBooks, getCover, getFile, putFile, storedIds } from "../../src/storage/db";

const fixtures = join(import.meta.dirname, "../fixtures");
const file = (name: string, as = name) => new File([readFileSync(join(fixtures, name))], as);

let now = 1_000_000;
let thumbnails: { size: number; type: string }[] = [];

const platform: Platform = {
  readPDF: (blob, password) =>
    readPDFInfo(
      async (source, pw) => {
        const task = pdfjs.getDocument({ data: await readAll(source), password: pw, verbosity: 0 });
        return { document: (await task.promise) as never, close: () => task.destroy() };
      },
      blob,
      password,
    ),
  async makeThumbnail(bytes, type) {
    thumbnails.push({ size: bytes.length, type });
    return { bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer, type: "image/jpeg" };
  },
  now: () => now,
};

let library: Library;

beforeEach(async () => {
  await closeDB();
  globalThis.indexedDB = new IDBFactory();
  now = 1_000_000;
  thumbnails = [];
  library = new Library(platform);
});

const kindOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof EPUBError || error instanceof ImportProblem) return error.kind;
    throw error;
  }
  return "no error";
};

describe("importing EPUBs", () => {
  it("stores the file and records its metadata", async () => {
    const result = await library.importBook(file("alice-epub3.epub"));
    expect(result.status).toBe("added");
    const record = result.record;
    expect(record.title).toBe("Alice's Adventures in Wonderland");
    expect(record.authors).toEqual(["Lewis Carroll"]);
    expect(record.language).toBe("en");
    expect(record.format).toBe("epub");
    expect(record.originalName).toBe("alice-epub3.epub");
    expect(record.lastOpenedAt).toBeUndefined();
    expect(record.progression).toBe(0);
    expect(record.addedAt).toBe(now);
    expect(await getAllBooks()).toEqual([record]);

    // The stored copy opens as the same book.
    const stored = (await getFile(record.id))!;
    expect(stored.size).toBe(record.size);
    expect((await Book.open(stored)).metadata.title).toBe(record.title);
  });

  it("makes a cover thumbnail from the book's cover image", async () => {
    const { record } = await library.importBook(file("frankenstein-epub3.epub"));
    expect(thumbnails).toEqual([{ size: expect.any(Number), type: "image/jpeg" }]);
    expect(record.hasCover).toBe(true);
    expect((await getCover(record.id))?.type).toBe("image/jpeg");
  });

  it("keeps one copy of the same file, but both editions of a book", async () => {
    const first = await library.importBook(file("alice-epub3.epub"));
    const second = await library.importBook(file("alice-epub3.epub", "renamed.epub"));
    expect(second.status).toBe("duplicate");
    expect(second.record.id).toBe(first.record.id);
    expect((await storedIds()).files).toHaveLength(1);

    // Different editions of the same book are different files, so both are kept.
    await library.importBook(file("alice-epub2.epub"));
    expect(await getAllBooks()).toHaveLength(2);
  });

  it("runs imports one at a time, so simultaneous copies can't both be added", async () => {
    const results = await Promise.all([library.importBook(file("alice-epub3.epub")), library.importBook(file("alice-epub3.epub"))]);
    expect(results.map((r) => r.status).sort()).toEqual(["added", "duplicate"]);
    expect(await getAllBooks()).toHaveLength(1);
  });

  it("rejects files that aren't books, leaving nothing behind", async () => {
    expect(await kindOf(library.importBook(new File(["this is not a zip"], "bogus.epub")))).toBe("notAZip");
    expect(await storedIds()).toEqual({ books: [], files: [], covers: [], annotationBooks: [] });
  });
});

describe("importing PDFs", () => {
  it("records the title, author and page-1 cover", async () => {
    const coverPages: number[] = [];
    const withCovers = new Library({
      ...platform,
      readPDF: (blob, password) =>
        readPDFInfo(
          async (source, pw) => {
            const task = pdfjs.getDocument({ data: await readAll(source), password: pw, verbosity: 0 });
            return { document: (await task.promise) as never, close: () => task.destroy() };
          },
          blob,
          password,
          async (page) => {
            coverPages.push(page.pageNumber);
            return { bytes: new ArrayBuffer(3), type: "image/jpeg" };
          },
        ),
    });
    const { record } = await withCovers.importBook(file("sample.pdf"));
    expect(record.format).toBe("pdf");
    expect(record.title).toBe("PocketBook sample PDF");
    expect(record.authors).toEqual(["PocketBook tests"]);
    expect(record.hasCover).toBe(true);
    expect(coverPages).toEqual([1]);
    expect((await withCovers.importBook(file("sample.pdf"))).status).toBe("duplicate");
  });

  it("falls back to the file name for leftover titles", async () => {
    expect((await library.importBook(file("Quarterly_Report.pdf"))).record.title).toBe("Quarterly Report");

    expect(pdfTitle(undefined, "notes.pdf")).toBe("notes");
    expect(pdfTitle("  ", "My_Notes.pdf")).toBe("My Notes");
    expect(pdfTitle("Untitled", "scan.pdf")).toBe("scan");
    expect(pdfTitle("thesis.tex", "Thesis_Final.pdf")).toBe("Thesis Final");
    expect(pdfTitle("A Real Title", "file.pdf")).toBe("A Real Title");
    expect(pdfTitle(null, ".pdf")).toBe("Untitled PDF");
  });

  it("rejects damaged PDFs, leaving nothing behind", async () => {
    expect(await kindOf(library.importBook(new File(["%PDF-1.4\nnot really a PDF at all"], "broken.pdf")))).toBe("unreadable");
    expect(await storedIds()).toEqual({ books: [], files: [], covers: [], annotationBooks: [] });
  });

  it("asks for a protected PDF's password, and keeps it only if asked to", async () => {
    expect(await kindOf(library.importBook(file("protected.pdf")))).toBe("needsPassword");
    expect(await kindOf(library.importBook(file("protected.pdf"), { password: "guess" }))).toBe("wrongPassword");
    expect(await storedIds()).toEqual({ books: [], files: [], covers: [], annotationBooks: [] });

    const { record } = await library.importBook(file("protected.pdf"), { password: "open sesame" });
    expect(record.title).toBe("Secret");
    expect(record.authors).toEqual(["A. Writer"]);
    expect(record.pdfPassword).toBeUndefined();

    await library.delete(record.id);
    const remembered = await library.importBook(file("protected.pdf"), { password: "open sesame", rememberPassword: true });
    expect(remembered.record.pdfPassword).toBe("open sesame");
    expect((await getAllBooks())[0].pdfPassword).toBe("open sesame");
  });

  it("never keeps a password for an EPUB", async () => {
    const { record } = await library.importBook(file("alice-epub3.epub"), { password: "x", rememberPassword: true });
    expect(record.pdfPassword).toBeUndefined();
  });
});

describe("deleting and tidying", () => {
  it("deletes a book's file, record and cover, and nothing else", async () => {
    const keep = (await library.importBook(file("time-machine-epub3.epub"))).record;
    const remove = (await library.importBook(file("alice-epub3.epub"))).record;
    await library.delete(remove.id);
    expect((await getAllBooks()).map((r) => r.id)).toEqual([keep.id]);
    expect(await storedIds()).toEqual({ books: [keep.id], files: [keep.id], covers: [keep.id], annotationBooks: [] });
  });

  it("reconciles: drops records without files, old orphan files and stray covers", async () => {
    const book = (await library.importBook(file("alice-epub3.epub"))).record;
    const kept = (await library.importBook(file("time-machine-epub3.epub"))).record;
    // The book's file disappears (as if cleared).
    const { deleteFile } = await import("../../src/storage/db");
    await deleteFile(book.id);
    // An import that stopped after storing its file, an hour and more ago; and one still going.
    vi.spyOn(Date, "now").mockReturnValue(now - 2 * 60 * 60 * 1000);
    await putFile("old-orphan", new Blob(["x"]));
    vi.spyOn(Date, "now").mockReturnValue(now);
    await putFile("new-orphan", new Blob(["x"]));
    vi.restoreAllMocks();
    // The device checks page's own files are never touched.
    await putFile("phase0-epub", new Blob(["x"]));

    expect(await library.reconcile()).toEqual({ records: 1, files: 1, covers: 0, annotations: 0 });
    const ids = await storedIds();
    expect(ids.books).toEqual([kept.id]);
    expect(ids.files.sort()).toEqual([kept.id, "new-orphan", "phase0-epub"].sort());
    expect(ids.covers).toEqual([kept.id]);
  });
});

describe("records", () => {
  const record = (over: Partial<BookRecord>): BookRecord => ({
    id: "x",
    format: "epub",
    originalName: "x.epub",
    size: 1,
    contentHash: "h",
    title: "T",
    authors: [],
    addedAt: 0,
    progression: 0,
    hasCover: false,
    ...over,
  });

  it("describes authors and reading status", () => {
    expect(authorLine(record({}))).toBe("Unknown Author");
    expect(authorLine(record({ authors: ["Ann Author", "Ed Itor"] }))).toBe("Ann Author and Ed Itor");
    expect(readingStatus(record({}))).toBe("new");
    expect(readingStatus(record({ lastOpenedAt: 5, progression: 0.4 }))).toBe("reading");
    expect(readingStatus(record({ lastOpenedAt: 5, progression: 0.995 }))).toBe("finished");
    expect(accessibilitySummary(record({ authors: ["Mary Shelley"], lastOpenedAt: 1, progression: 0.4 }))).toBe(
      "by Mary Shelley, 40% read",
    );
    expect(accessibilitySummary(record({ format: "pdf" }))).toBe("PDF, new");
  });

  it("sorts the library naturally", () => {
    const books = [
      record({ id: "1", title: "Book 10", authors: ["Carroll"], addedAt: 1 }),
      record({ id: "2", title: "book 2", authors: ["Austen"], addedAt: 2, lastOpenedAt: 50 }),
      record({ id: "3", title: "Alpha", authors: ["Carroll"], addedAt: 3, lastOpenedAt: 10 }),
    ];
    const titles = (sort: Parameters<typeof sortBooks>[1]) => sortBooks(books, sort).map((b) => b.title);
    expect(titles("title")).toEqual(["Alpha", "book 2", "Book 10"]); // natural order
    expect(titles("author")).toEqual(["book 2", "Alpha", "Book 10"]);
    expect(titles("added")).toEqual(["Alpha", "book 2", "Book 10"]);
    expect(titles("recent")).toEqual(["book 2", "Alpha", "Book 10"]);
  });

  it("searches titles and authors ignoring case and accents", () => {
    const book = record({ title: "Les Misérables", authors: ["Victor Hugo"] });
    expect(matchesSearch(book, "miserables")).toBe(true);
    expect(matchesSearch(book, "HUGO")).toBe(true);
    expect(matchesSearch(book, "  ")).toBe(true);
    expect(matchesSearch(book, "dickens")).toBe(false);
  });

  it("judges the format by extension, then by content", async () => {
    expect(await detectFormat(new File(["%PDF-1.7 ..."], "no-extension"))).toBe("pdf");
    expect(await detectFormat(new File(["PK..."], "book.EPUB"))).toBe("epub");
    expect(await detectFormat(new File(["PK..."], "book.pdf"))).toBe("pdf");
    expect(await detectFormat(new File(["PK..."], "mystery"))).toBe("epub");
  });
});
