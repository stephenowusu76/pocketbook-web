// The EPUB engine: parses EPUB files (ZIP + XML) into a Book. No DOM, no UI, no networking, no
// dependencies, so it runs in the page, the service worker, Web Workers and Node alike.
// Port of the native app's EPUBCore (see PLAN.md, phase 1).

export { Book } from "./book";
export { EPUBError, type EPUBErrorKind } from "./errors";
export { directoryOf, makeHref, normalizePath, resolveHref, type Href } from "./href";
export { makeLocation, parseLocation, type Location } from "./location";
export { guessMediaType } from "./mediaTypes";
export { flattenTOC, type ManifestItem, type Metadata, type ReadingDirection, type SpineItem, type TOCEntry } from "./model";
export { searchPattern, searchResultID, searchText, type SearchResult } from "./search";
export { blobSource, bytesSource, readAll, type ByteSource } from "./source";
export { defaultLimits, ZipArchive, type ZipEntry, type ZipLimits } from "./zip";
