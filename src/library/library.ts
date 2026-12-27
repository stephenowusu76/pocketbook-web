// Adds, removes and tidies the books on this device. Port of the native app's Library.swift.
//
// The parts that need a browser (drawing a cover thumbnail, rendering a PDF's first page) are
// passed in as a `Platform`, so this runs unchanged in the unit tests on real files.

import { Book } from "../engine/book";
import { sha256OfBlob } from "../engine/sha256";
import {
  deleteAnnotationsOfBook,
  deleteBook,
  deleteCover,
  deleteFile,
  findBookByHash,
  getAllBooks,
  getFile,
  putBook,
  putFile,
  storedIds,
  type StoredCover,
} from "../storage/db";
import { detectFormat, pdfTitle, type BookFormat, type BookRecord } from "./model";

export type ImportProblemKind = "unreadable" | "needsPassword" | "wrongPassword" | "empty";

/** Why a PDF couldn't be added. (EPUB problems are the engine's EPUBErrors.) */
export class ImportProblem extends Error {
  constructor(readonly kind: ImportProblemKind) {
    super(
      {
        unreadable: "It isn't a PDF, or the file is damaged.",
        needsPassword: "It's protected with a password.",
        wrongPassword: "That password isn't right.",
        empty: "It has no pages.",
      }[kind],
    );
    this.name = "ImportProblem";
  }
}

export interface PDFInfo {
  title?: string;
  author?: string;
  pageCount: number;
  cover: StoredCover | null;
}

export interface Platform {
  /** Opens a PDF to describe it. Throws ImportProblem (needsPassword, wrongPassword, unreadable, empty). */
  readPDF(file: Blob, password?: string): Promise<PDFInfo>;
  /** A small JPEG of a cover image, or null if it can't be decoded. */
  makeThumbnail(bytes: Uint8Array, type: string): Promise<StoredCover | null>;
  now?(): number;
  newID?(): string;
}

export interface ImportOptions {
  /** For a protected PDF. */
  password?: string;
  /** Keep the password with the book (unencrypted), so it opens without asking. */
  rememberPassword?: boolean;
}

export type ImportResult = { status: "added" | "duplicate"; record: BookRecord };

/** Files the device checks page stores for its own tests; never part of the library. */
const CHECKS_PREFIX = "phase0-";
/** A file without a record is left alone this long, in case another tab is still adding it. */
const ORPHAN_GRACE_MS = 60 * 60 * 1000;

export class Library {
  /** Imports run one at a time, so two copies of the same file can't both pass the duplicate check. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly platform: Platform) {}

  list(): Promise<BookRecord[]> {
    return getAllBooks();
  }

  /**
   * Copies an EPUB or PDF into the library and records it. The file is opened before it's kept,
   * so unreadable or DRM-protected books are rejected and leave nothing behind.
   */
  importBook(file: Blob & { name?: string }, options: ImportOptions = {}): Promise<ImportResult> {
    const run = this.queue.then(() => this.importNow(file, options));
    this.queue = run.catch(() => {});
    return run;
  }

  private async importNow(file: Blob & { name?: string }, options: ImportOptions): Promise<ImportResult> {
    const format = await detectFormat(file);
    const contentHash = await sha256OfBlob(file);
    const existing = await findBookByHash(contentHash);
    if (existing) return { status: "duplicate", record: existing };

    const name = file.name ?? (format === "pdf" ? "Untitled.pdf" : "Untitled.epub");
    const described = format === "epub" ? await this.describeEPUB(file) : await this.describePDF(file, name, options.password);

    const record: BookRecord = {
      id: this.platform.newID?.() ?? crypto.randomUUID(),
      format,
      originalName: name,
      size: file.size,
      contentHash,
      ...described.fields,
      addedAt: this.platform.now?.() ?? Date.now(),
      progression: 0,
      hasCover: described.cover !== null,
      ...(format === "pdf" && options.rememberPassword && options.password ? { pdfPassword: options.password } : {}),
    };

    await putFile(record.id, file);
    try {
      await putBook(record, described.cover ?? undefined);
    } catch (error) {
      await deleteFile(record.id).catch(() => {});
      throw error;
    }
    return { status: "added", record };
  }

  private async describeEPUB(file: Blob): Promise<Described> {
    const book = await Book.open(file);
    const { title, authors, language } = book.metadata;
    const coverBytes = await book.coverImage();
    const cover = coverBytes ? await this.platform.makeThumbnail(coverBytes, book.mediaType(book.coverPath!)) : null;
    return { fields: { title, authors, ...(language ? { language } : {}) }, cover };
  }

  private async describePDF(file: Blob, name: string, password?: string): Promise<Described> {
    const info = await this.platform.readPDF(file, password);
    if (info.pageCount === 0) throw new ImportProblem("empty");
    const author = info.author?.trim();
    return { fields: { title: pdfTitle(info.title, name), authors: author ? [author] : [] }, cover: info.cover };
  }

  /** Removes the book's file, record and cover (and so its reading position and password). */
  async delete(id: string): Promise<void> {
    await deleteBook(id);
  }

  /**
   * Brings records and files back in step after anything that stopped half-way:
   * - records whose file has gone are removed;
   * - files without a record (an import that didn't finish) are removed, once old enough that
   *   another tab can't still be adding them;
   * - covers, bookmarks and highlights without a record are removed.
   */
  async reconcile(): Promise<{ records: number; files: number; covers: number; annotations: number }> {
    const ids = await storedIds();
    const books = new Set(ids.books);
    const files = new Set(ids.files);
    const removed = { records: 0, files: 0, covers: 0, annotations: 0 };

    const deleted = new Set<string>(); // with their covers and annotations
    for (const id of ids.books) {
      if (!files.has(id)) {
        await deleteBook(id);
        deleted.add(id);
        removed.records++;
      }
    }
    const now = this.platform.now?.() ?? Date.now();
    for (const id of ids.files) {
      if (books.has(id) || id.startsWith(CHECKS_PREFIX)) continue;
      const stored = await getFile(id);
      if (stored && now - (stored.storedAt ?? 0) > ORPHAN_GRACE_MS) {
        await deleteFile(id);
        removed.files++;
      }
    }
    for (const id of ids.covers) {
      if (!books.has(id) && !deleted.has(id)) {
        await deleteCover(id);
        removed.covers++;
      }
    }
    for (const id of ids.annotationBooks) {
      if (!books.has(id) && !deleted.has(id)) {
        await deleteAnnotationsOfBook(id);
        removed.annotations++;
      }
    }
    return removed;
  }
}

interface Described {
  fields: Pick<BookRecord, "title" | "authors" | "language">;
  cover: StoredCover | null;
}

export type { BookFormat };
