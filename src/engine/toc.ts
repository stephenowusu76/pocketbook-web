// The table of contents: from the EPUB 3 nav document, falling back to the EPUB 2 NCX. Port of the
// native app's EPUBCore/Parsing/TOCParser.swift.
//
// A missing or broken TOC never stops a book from opening: the result is just empty.

import { resolveHref } from "./href";
import type { TOCEntry } from "./model";
import type { PackageDocument } from "./packageDocument";
import { parseXMLBytes, type XElement } from "./xml";
import type { ZipArchive } from "./zip";

export async function parseTOC(pkg: PackageDocument, archive: ZipArchive): Promise<TOCEntry[]> {
  for (const [path, parse] of [
    [pkg.navPath, parseNav],
    [pkg.ncxPath, parseNCX],
  ] as const) {
    if (!path) continue;
    try {
      const entries = parse(await archive.read(path), path);
      if (entries.length) return entries;
    } catch {
      /* try the next source */
    }
  }
  return [];
}

// MARK: - EPUB 3 nav document

export function parseNav(bytes: Uint8Array, path: string): TOCEntry[] {
  const root = parseXMLBytes(bytes, path);
  const navs = root.descendants("nav");
  const tocNav = navs.find((nav) => tokens(nav.attr("type")).includes("toc")) ?? (navs.length === 1 ? navs[0] : undefined);
  const list = tocNav?.first("ol");
  return list ? parseList(list, path) : [];
}

function parseList(ol: XElement, basePath: string): TOCEntry[] {
  return ol.all("li").flatMap((li) => {
    const label = li.elements.find((e) => e.name === "a" || e.name === "span");
    const title = label?.collapsedText ?? "";
    const rawHref = label?.name === "a" ? label.attr("href") : undefined;
    const href = rawHref !== undefined ? resolveHref(rawHref, basePath) : null;
    const nested = li.first("ol");
    const children = nested ? parseList(nested, basePath) : [];
    if (!title && !children.length) return [];
    return [href ? { title, href, children } : { title, children }];
  });
}

// MARK: - EPUB 2 NCX

export function parseNCX(bytes: Uint8Array, path: string): TOCEntry[] {
  const navMap = parseXMLBytes(bytes, path).first("navMap");
  return navMap ? parseNavPoints(navMap, path) : [];
}

function parseNavPoints(parent: XElement, basePath: string): TOCEntry[] {
  return parent.all("navPoint").flatMap((point) => {
    const title = point.first("navLabel")?.first("text")?.collapsedText ?? "";
    const src = point.first("content")?.attr("src");
    const href = src !== undefined ? resolveHref(src, basePath) : null;
    const children = parseNavPoints(point, basePath);
    if (!title && !children.length) return [];
    return [href ? { title, href, children } : { title, children }];
  });
}

function tokens(value: string | undefined): string[] {
  return (value ?? "").split(/\s+/).filter(Boolean);
}
