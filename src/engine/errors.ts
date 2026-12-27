// Everything that can go wrong while opening or reading an EPUB. Same cases and wording as the
// native app's EPUBCore/EPUBError.swift.

export type EPUBErrorKind =
  /** The file isn't a ZIP archive (no end-of-central-directory record). */
  | "notAZip"
  /** The ZIP structure is damaged (bad offsets, sizes, checksums, truncated data). */
  | "corruptArchive"
  /** A valid ZIP feature we deliberately don't support (ZIP64, multi-disk, odd compression). */
  | "unsupportedArchive"
  /** A ZIP entry is password-encrypted. */
  | "encryptedEntry"
  /** An entry would decompress to more than the size limit. */
  | "entryTooLarge"
  /** A file the book refers to isn't in the archive. */
  | "missingEntry"
  /** An XML file (container, OPF, nav, NCX, chapter) couldn't be parsed. */
  | "invalidXML"
  /** No package document (.opf) could be found. */
  | "missingPackageDocument"
  /** The package document lists no readable content in its spine. */
  | "emptySpine"
  /** The book is DRM-protected (Adobe ADEPT, Apple FairPlay, etc.). */
  | "drmProtected";

export class EPUBError extends Error {
  constructor(
    readonly kind: EPUBErrorKind,
    /** The path or technical detail the message is about. */
    readonly detail = "",
  ) {
    super(describe(kind, detail));
    this.name = "EPUBError";
  }
}

function describe(kind: EPUBErrorKind, detail: string): string {
  switch (kind) {
    case "notAZip":
      return "This file isn't a valid EPUB (it isn't a ZIP archive).";
    case "corruptArchive":
      return `This EPUB file is damaged: ${detail}`;
    case "unsupportedArchive":
      return `This EPUB uses an unsupported ZIP feature: ${detail}`;
    case "encryptedEntry":
      return `This EPUB contains an encrypted file (${detail}).`;
    case "entryTooLarge":
      return `A file in this EPUB is too large to open (${detail}).`;
    case "missingEntry":
      return `This EPUB is missing a file: ${detail}`;
    case "invalidXML":
      return `This EPUB has a malformed file (${detail})`;
    case "missingPackageDocument":
      return "This EPUB has no package document (.opf).";
    case "emptySpine":
      return "This EPUB has no readable chapters.";
    case "drmProtected":
      return "This book is DRM-protected. Only DRM-free EPUBs can be opened.";
  }
}
