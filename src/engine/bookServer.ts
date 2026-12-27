// Serves a stored book's files at `<scope>book/<book id>/<archive path>`, straight from the ZIP.
// The service worker's counterpart to the native app's EPUBSchemeHandler: nothing is unpacked and
// nothing is fetched from a server, and every response carries a strict Content-Security-Policy
// that allows no scripts and nothing from outside this one book.

import { guessMediaType, isMarkup } from "./mediaTypes";
import { sanitizeMarkup } from "./sanitize";
import type { ByteSource } from "./source";
import { ZipArchive } from "./zip";

export const BOOK_PATH = "book/";

export type LoadBook = (id: string) => Promise<ByteSource | undefined>;

/**
 * The CSP for one book's pages: only that book's own files, inline styles and data: URLs, and no
 * scripts.
 *
 * - `script-src 'none'` is what stops the book's JavaScript: <script> elements (inline, external,
 *   SVG), inline `on…` handlers and `javascript:` URLs. Frames inside the page (srcdoc, the book's
 *   own pages) inherit or carry the same policy.
 * - `sandbox allow-same-origin allow-scripts` adds the rest of the sandbox (no popups, forms,
 *   modals, downloads or navigating the app) while staying same-origin, so the app's reader code
 *   can reach in. It has to allow scripts: WebKit doesn't deliver any event in a script-disabled
 *   document, even to listeners the app adds from outside, and the reader needs those events for
 *   taps, links and selection (phase 0, on a real iPhone). The CSP above still runs none of the
 *   book's.
 * - The sandbox comes from here rather than an iframe `sandbox` attribute because WebKit won't let
 *   a service worker control a frame sandboxed by attribute without `allow-scripts`.
 */
export function bookContentSecurityPolicy(bookBase: string): string {
  const self = bookBase; // e.g. https://host/app/book/<id>/ (a path prefix)
  return [
    "sandbox allow-same-origin allow-scripts",
    `default-src ${self} data:`,
    "script-src 'none'",
    `style-src ${self} data: 'unsafe-inline'`,
    `img-src ${self} data: blob:`,
    `font-src ${self} data:`,
    `media-src ${self} data: blob:`,
    "connect-src 'none'",
    "object-src 'none'",
    `frame-src ${self}`,
    "form-action 'none'",
    `base-uri ${self}`,
  ].join("; ");
}

/** The URL a book file is served at, given the service worker's scope (or the app's base URL). */
export function bookFileURL(scope: string, bookId: string, archivePath: string): string {
  const encoded = archivePath.split("/").map(encodeURIComponent).join("/");
  return new URL(`${BOOK_PATH}${encodeURIComponent(bookId)}/${encoded}`, scope).href;
}

export class BookServer {
  /** Open archives by book id; a book's central directory is read once, not per request. */
  private archives = new Map<string, Promise<ZipArchive>>();
  private static readonly maxOpen = 4;

  constructor(
    private readonly scope: string,
    private readonly load: LoadBook,
  ) {}

  /** Is this a request for a book file? */
  matches(url: URL): boolean {
    return url.href.startsWith(new URL(BOOK_PATH, this.scope).href);
  }

  /** Forget a book's open archive (after it's deleted or replaced). */
  forget(id: string): void {
    this.archives.delete(id);
  }

  async respond(url: URL): Promise<Response> {
    const rest = url.href.slice(new URL(BOOK_PATH, this.scope).href.length).split(/[?#]/)[0];
    const slash = rest.indexOf("/");
    if (slash <= 0) return notFound();
    let id: string;
    let path: string;
    try {
      id = decodeURIComponent(rest.slice(0, slash));
      path = rest.slice(slash + 1).split("/").map(decodeURIComponent).join("/");
    } catch {
      return notFound();
    }

    const bookBase = new URL(`${BOOK_PATH}${encodeURIComponent(id)}/`, this.scope).href;
    const headers = {
      "Content-Security-Policy": bookContentSecurityPolicy(bookBase),
      "X-Content-Type-Options": "nosniff",
      "X-DNS-Prefetch-Control": "off",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    };

    let archive: ZipArchive;
    try {
      archive = await this.archive(id);
    } catch {
      this.archives.delete(id);
      return notFound(headers);
    }
    if (!archive.has(path)) return notFound(headers);

    let mediaType = guessMediaType(path);
    let body: Uint8Array;
    try {
      body = await archive.read(path);
    } catch (error) {
      if (!isMarkup(mediaType)) return notFound(headers);
      // A chapter that can't be read gets a page saying so rather than a blank screen.
      body = new TextEncoder().encode(errorPage(error instanceof Error ? error.message : String(error)));
      mediaType = "application/xhtml+xml; charset=utf-8";
    }

    if (isMarkup(mediaType)) {
      const sanitized = sanitizeMarkup(body);
      body = sanitized.bytes;
      if (sanitized.charset) mediaType = `${mediaType.split(";")[0]}; charset=utf-8`;
    }

    return new Response(body as Uint8Array<ArrayBuffer>, {
      status: 200,
      headers: { ...headers, "Content-Type": mediaType, "Content-Length": String(body.length) },
    });
  }

  private archive(id: string): Promise<ZipArchive> {
    let archive = this.archives.get(id);
    if (!archive) {
      archive = this.load(id).then((file) => {
        if (!file) throw new Error(`no book ${id}`);
        return ZipArchive.open(file);
      });
      this.archives.set(id, archive);
      while (this.archives.size > BookServer.maxOpen) {
        this.archives.delete(this.archives.keys().next().value!);
      }
    }
    return archive;
  }
}

function notFound(headers: Record<string, string> = {}): Response {
  return new Response("Not found", { status: 404, headers: { ...headers, "Content-Type": "text/plain" } });
}

function errorPage(message: string): string {
  const escaped = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Unreadable chapter</title></head>
<body><div style="margin-top: 30vh; text-align: center; font-family: system-ui, sans-serif;">
<p style="font-weight: 600;">This part of the book can’t be shown.</p>
<p style="opacity: 0.7; font-size: 0.9em;">${escaped}</p>
<p style="opacity: 0.7; font-size: 0.9em;">You can keep reading from the next chapter.</p>
</div></body></html>`;
}
