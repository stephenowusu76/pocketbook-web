// Links to places inside a book, and path arithmetic for archive paths. Port of the native app's
// EPUBCore/Model/Href.swift.
//
// Archive paths are relative to the archive root, use `/` and never contain `.` or `..` segments.
// Anything that would climb above the root is rejected rather than clamped.

/** A file path in the archive plus an optional `#fragment`. */
export interface Href {
  /** Full path of the file inside the archive, e.g. `OEBPS/chapter1.xhtml`. Never starts with `/`. */
  readonly path: string;
  /** The part after `#`, if any (an element id inside the file). */
  readonly fragment?: string;
}

export function makeHref(path: string, fragment?: string | null): Href {
  return fragment ? { path, fragment } : { path };
}

/** The folder part of a path, with a trailing slash, or "" at the root.
 *  `"OEBPS/text/ch1.xhtml"` → `"OEBPS/text/"`. */
export function directoryOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash + 1) : "";
}

/** Collapses `.` and `..` segments and duplicate slashes. Null if the path climbs above the root. */
export function normalizePath(path: string): string | null {
  const parts: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join("/");
}

/**
 * Resolves an `href` found in the file at `basePath` to a place in the archive.
 *
 * Null for external links (`http:`, `mailto:` …), empty hrefs and paths that would escape the
 * archive. A bare `#fragment` points into `basePath` itself.
 */
export function resolveHref(href: string, basePath: string): Href | null {
  const trimmed = href.trim();
  if (!trimmed || hasScheme(trimmed)) return null;

  let pathPart = trimmed;
  let fragment: string | undefined;
  const hash = pathPart.indexOf("#");
  if (hash >= 0) {
    fragment = pathPart.slice(hash + 1);
    pathPart = pathPart.slice(0, hash);
  }
  const query = pathPart.indexOf("?");
  if (query >= 0) pathPart = pathPart.slice(0, query);

  // hrefs are URL-encoded ("my%20file.xhtml"); archive names are not.
  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    /* malformed escapes: use it as written */
  }

  const joined = decoded === "" ? basePath : decoded.startsWith("/") ? decoded : directoryOf(basePath) + decoded;
  const normalized = normalizePath(joined);
  if (!normalized) return null;
  return makeHref(normalized, fragment);
}

/** True for `scheme:` prefixed strings like `http://x`, `mailto:a`, `data:…`. */
function hasScheme(s: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.\-]*:/.test(s);
}
