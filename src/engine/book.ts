// An opened EPUB: metadata, reading order, table of contents and access to its files. Port of the
// native app's EPUBCore/Book.swift.
//
//   const book = await Book.open(file);
//   console.log(book.metadata.title, book.spine.length, book.toc.length);
//   const html = await book.readText(book.spine[0].path);
//
// Opening a book reads only the ZIP directory and a few small XML files. Chapters and images are
// decompressed on demand. A Book doesn't change after it's opened.

import { ensureNotDRMProtected, findPackagePath } from "./container";
import { EPUBError } from "./errors";
import { resolveHref, type Href } from "./href";
import { makeLocation, type Location } from "./location";
import { guessMediaType } from "./mediaTypes";
import type { ManifestItem, Metadata, ReadingDirection, SpineItem, TOCEntry } from "./model";
import { parsePackageDocument } from "./packageDocument";
import { searchPattern, searchText, type SearchResult } from "./search";
import type { ByteSource } from "./source";
import { decodeMarkup } from "./text";
import { parseTOC } from "./toc";
import { parseXMLBytes } from "./xml";
import { defaultLimits, ZipArchive, type ZipLimits } from "./zip";

export class Book {
  private readonly manifestByPath = new Map<string, ManifestItem>();
  private readonly spineIndexByPath = new Map<string, number>();
  /** Running total of spine item sizes, used to turn locations into whole-book progress.
   *  `cumulativeSizes[i]` = total uncompressed size of spine items 0..<i. */
  private readonly cumulativeSizes: number[] = [0];

  private constructor(
    readonly archive: ZipArchive,
    /** Archive path of the package document (.opf). */
    readonly packagePath: string,
    /** EPUB version from the package document, e.g. "3.0" or "2.0". */
    readonly version: string,
    readonly metadata: Metadata,
    /** Every file the manifest declares, in document order. */
    readonly manifest: readonly ManifestItem[],
    /** The reading order. */
    readonly spine: readonly SpineItem[],
    /** Table of contents (may be empty for books that don't provide one). */
    readonly toc: readonly TOCEntry[],
    /** Archive path of the cover image, if the book declares or obviously contains one. */
    readonly coverPath: string | undefined,
    readonly readingDirection: ReadingDirection,
  ) {
    for (const item of manifest) if (!this.manifestByPath.has(item.path)) this.manifestByPath.set(item.path, item);
    spine.forEach((item, i) => {
      if (!this.spineIndexByPath.has(item.path)) this.spineIndexByPath.set(item.path, i);
    });
    let running = 0;
    for (const item of spine) {
      running += Math.max(1, archive.entry(item.path)?.uncompressedSize ?? 1);
      this.cumulativeSizes.push(running);
    }
  }

  static async open(source: ByteSource | Blob | Uint8Array, limits: ZipLimits = defaultLimits): Promise<Book> {
    const archive = await ZipArchive.open(source, limits);
    await ensureNotDRMProtected(archive);
    const packagePath = await findPackagePath(archive);
    const pkg = parsePackageDocument(await archive.read(packagePath), packagePath);

    // Drop spine items whose files are missing, rather than failing on the whole book.
    const spine = pkg.spine.filter((item) => archive.has(item.path));
    if (!spine.length) throw new EPUBError("emptySpine");

    const coverPath = pkg.coverPath && archive.has(pkg.coverPath) ? pkg.coverPath : undefined;
    return new Book(
      archive,
      packagePath,
      pkg.version,
      pkg.metadata,
      pkg.manifest,
      spine,
      await parseTOC(pkg, archive),
      coverPath,
      pkg.readingDirection,
    );
  }

  // MARK: - Files

  /** Decompressed contents of the file at an archive path (a spine item's or an Href's path). */
  read(path: string): Promise<Uint8Array> {
    return this.archive.read(path);
  }

  /** A text file's contents, decoded as its BOM or XML declaration says. */
  async readText(path: string): Promise<string> {
    const bytes = await this.read(path);
    return decodeMarkup(bytes) ?? new TextDecoder().decode(bytes);
  }

  /** The cover image's bytes, or null if the book has no readable cover. */
  async coverImage(): Promise<Uint8Array | null> {
    if (!this.coverPath) return null;
    return this.archive.read(this.coverPath).catch(() => null);
  }

  /** Media type of a file: from the manifest when declared, otherwise guessed from its extension. */
  mediaType(path: string): string {
    return this.manifestByPath.get(path)?.mediaType ?? guessMediaType(path);
  }

  manifestItem(path: string): ManifestItem | undefined {
    return this.manifestByPath.get(path);
  }

  /** Resolves a link found inside the file at `basePath` (e.g. an `<a href>` in a chapter). Null
   *  for external links and paths outside the book. */
  resolve(href: string, basePath: string): Href | null {
    return resolveHref(href, basePath);
  }

  // MARK: - Reading order

  /** Position in the spine of the content document at `path`. */
  spineIndex(path: string): number | undefined {
    return this.spineIndexByPath.get(path);
  }

  /** Where a table-of-contents entry (or any Href) lands in the reading order. */
  locationOf(href: Href): Location | null {
    const index = this.spineIndex(href.path);
    return index === undefined ? null : makeLocation(index, 0, href.fragment);
  }

  /** Progress through the whole book (0…1), weighting each chapter by its size. */
  totalProgression(location: Location): number {
    const sizes = this.cumulativeSizes;
    const i = Math.min(Math.max(location.spineIndex, 0), this.spine.length - 1);
    const start = sizes[i];
    const length = sizes[i + 1] - sizes[i];
    const total = sizes[this.spine.length];
    return Math.min(1, Math.max(0, (start + location.progression * length) / total));
  }

  /** The location at a given fraction (0…1) of the whole book. Inverse of `totalProgression`. */
  locationAtTotalProgression(fraction: number): Location {
    const sizes = this.cumulativeSizes;
    const total = sizes[this.spine.length];
    const target = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0)) * total;
    // Last spine item whose start is <= target.
    let i = 0;
    while (i + 1 < this.spine.length && sizes[i + 1] <= target) i++;
    return makeLocation(i, (target - sizes[i]) / (sizes[i + 1] - sizes[i]));
  }

  // MARK: - Text and search

  /** The text of a spine item's `<body>`, exactly as a browser exposes it as
   *  `document.body.textContent`, so search offsets map straight onto the page. */
  async bodyText(spineIndex: number): Promise<string> {
    const path = this.spine[spineIndex].path;
    const root = parseXMLBytes(await this.read(path), path);
    const body = root.name === "body" ? root : root.descendants("body")[0];
    return body?.textContent ?? "";
  }

  /**
   * Finds `query` throughout the book, in reading order. Case-insensitive, and any run of
   * whitespace in the query matches any run of whitespace (including line breaks and non-breaking
   * spaces) in the text. Chapters that can't be read are skipped. Stops after `limit` matches, or
   * as soon as `stop()` returns true (checked between chapters: a newer search has started).
   */
  async search(query: string, limit = 1000, stop?: () => boolean): Promise<SearchResult[]> {
    const pattern = searchPattern(query);
    if (!pattern) return [];
    const results: SearchResult[] = [];
    for (let index = 0; index < this.spine.length && results.length < limit; index++) {
      if (stop?.()) break;
      let text: string;
      try {
        text = await this.bodyText(index);
      } catch {
        continue;
      }
      results.push(
        ...searchText(pattern, text, index, limit - results.length, (offset) => (text.length ? offset / text.length : 0)),
      );
    }
    return results;
  }
}
