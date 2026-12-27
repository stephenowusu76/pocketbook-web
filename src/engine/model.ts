// The parts of a book. Port of the native app's EPUBCore/Model/BookModel.swift.

import type { Href } from "./href";

/** Descriptive information from the package document's `<metadata>`. */
export interface Metadata {
  title: string;
  /** Authors (creators with no role or role `aut`); falls back to all creators. */
  authors: string[];
  language?: string;
  /** The package's unique identifier (often an ISBN, UUID or URL). */
  identifier?: string;
  publisher?: string;
  date?: string;
  description?: string;
  subjects: string[];
}

/** A file declared in the package manifest. */
export interface ManifestItem {
  readonly id: string;
  /** Full archive path, e.g. `OEBPS/images/cover.jpg`. */
  readonly path: string;
  readonly mediaType: string;
  /** EPUB 3 properties such as `nav`, `cover-image`, `scripted`, `svg`. */
  readonly properties: ReadonlySet<string>;
}

/** One entry in the reading order. */
export interface SpineItem {
  readonly idref: string;
  /** Full archive path of the content document. */
  readonly path: string;
  readonly mediaType: string;
  /** False for auxiliary content (`linear="no"`), such as pop-up footnotes or answer keys. */
  readonly isLinear: boolean;
  readonly properties: ReadonlySet<string>;
}

/** One entry in the table of contents. Entries can nest. */
export interface TOCEntry {
  readonly title: string;
  /** Where the entry points. Absent for headings that only group their children. */
  readonly href?: Href;
  readonly children: readonly TOCEntry[];
}

/** An entry and all of its descendants, depth-first. */
export function flattenTOC(entries: readonly TOCEntry[]): TOCEntry[] {
  return entries.flatMap((entry) => [entry, ...flattenTOC(entry.children)]);
}

/** The book's page-turn direction (`page-progression-direction` on the spine). `default`: not
 *  specified, so the language's natural direction. */
export type ReadingDirection = "ltr" | "rtl" | "default";
