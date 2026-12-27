// A book in the library, and the rules around it. Ports of the native app's BookRecord.swift,
// LibrarySort (LibraryView.swift), BookFormat and PDFFile.title.

import type { Location } from "../engine/location";

export type BookFormat = "epub" | "pdf";

export interface BookRecord {
  /** Also the key of the book's file in the `files` store. */
  readonly id: string;
  readonly format: BookFormat;
  /** The file name it was added from. */
  readonly originalName: string;
  readonly size: number;
  /** SHA-256 of the file, used to spot duplicate imports. */
  readonly contentHash: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly language?: string;
  /** Milliseconds since 1970. */
  readonly addedAt: number;
  readonly lastOpenedAt?: number;
  /** Whole-book progress, 0…1 (from `location`, kept for sorting and display). */
  readonly progression: number;
  readonly location?: Location;
  /** A thumbnail is in the `covers` store. */
  readonly hasCover: boolean;
  /** PDF only, and only if the person chose "Remember on this device". Stored unencrypted. */
  readonly pdfPassword?: string;
}

/** "Lewis Carroll", "Ann Author and Ed Itor", or "Unknown Author". */
export function authorLine(record: Pick<BookRecord, "authors">): string {
  const authors = record.authors.filter(Boolean);
  if (!authors.length) return "Unknown Author";
  return new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(authors);
}

export function isFinished(record: Pick<BookRecord, "progression">): boolean {
  return record.progression >= 0.99;
}

export type ReadingStatus = "new" | "reading" | "finished";

export function readingStatus(record: Pick<BookRecord, "progression" | "lastOpenedAt">): ReadingStatus {
  if (isFinished(record)) return "finished";
  return record.lastOpenedAt === undefined ? "new" : "reading";
}

/** "by Mary Shelley, 40% read", for VoiceOver. */
export function accessibilitySummary(record: BookRecord): string {
  const status = readingStatus(record);
  const state = status === "finished" ? "finished" : status === "new" ? "new" : `${Math.round(record.progression * 100)}% read`;
  if (record.format === "pdf") return record.authors.length ? `PDF, by ${authorLine(record)}, ${state}` : `PDF, ${state}`;
  return `by ${authorLine(record)}, ${state}`;
}

// MARK: - Format

/** Judged by the file's extension, or by its first bytes when the extension is something else. */
export async function detectFormat(file: Blob & { name?: string }): Promise<BookFormat> {
  const name = (file.name ?? "").toLowerCase();
  if (name.endsWith(".pdf")) return "pdf";
  if (name.endsWith(".epub")) return "epub";
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  return new TextDecoder("latin1").decode(head).includes("%PDF-") ? "pdf" : "epub";
}

// MARK: - PDF titles

const LEFTOVER_SUFFIXES = [".doc", ".docx", ".pdf", ".rtf", ".odt", ".pages", ".indd", ".tex", ".dvi", ".qxd", ".ppt", ".pptx"];

/**
 * A PDF's own title, unless it's missing or obviously left over from the program that made it
 * ("Microsoft Word - report.docx", "Untitled"): then a tidied-up file name.
 */
export function pdfTitle(title: string | undefined | null, fileName: string): string {
  const stem = fileName.replace(/\.[^./]*$/, "");
  const fallback = stem.replace(/_/g, " ").trim();
  const own = title?.trim();
  if (!own) return fallback || "Untitled PDF";
  const lower = own.toLowerCase();
  if (lower === "untitled" || lower.startsWith("microsoft ") || LEFTOVER_SUFFIXES.some((s) => lower.endsWith(s))) {
    return fallback || own;
  }
  return own;
}

// MARK: - Sorting and searching

export type LibrarySort = "recent" | "title" | "author" | "added";

export const SORT_LABELS: Record<LibrarySort, string> = {
  recent: "Recently Read",
  title: "Title",
  author: "Author",
  added: "Date Added",
};

/** Natural, case-insensitive order ("Book 2" before "Book 10"), like Finder. */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function sortBooks(records: readonly BookRecord[], sort: LibrarySort): BookRecord[] {
  const list = [...records];
  switch (sort) {
    case "recent":
      return list.sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt));
    case "title":
      return list.sort((a, b) => collator.compare(a.title, b.title));
    case "author":
      return list.sort((a, b) => collator.compare(authorLine(a), authorLine(b)) || collator.compare(a.title, b.title));
    case "added":
      return list.sort((a, b) => b.addedAt - a.addedAt);
  }
}

/** Case- and accent-insensitive match on title or author. */
export function matchesSearch(record: BookRecord, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  return fold(record.title).includes(q) || fold(authorLine(record)).includes(q);
}

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}
