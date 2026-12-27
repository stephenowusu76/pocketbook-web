// The package document (the .opf file): metadata, manifest and spine. Port of the native app's
// EPUBCore/Parsing/PackageDocument.swift.

import { EPUBError } from "./errors";
import { resolveHref } from "./href";
import { guessMediaType } from "./mediaTypes";
import type { ManifestItem, Metadata, ReadingDirection, SpineItem } from "./model";
import { parseXMLBytes, type XElement } from "./xml";

export interface PackageDocument {
  version: string;
  metadata: Metadata;
  /** Manifest items in document order. Remote resources and paths outside the archive are dropped. */
  manifest: ManifestItem[];
  spine: SpineItem[];
  readingDirection: ReadingDirection;
  coverPath?: string;
  /** EPUB 3 navigation document (manifest item with the `nav` property). */
  navPath?: string;
  /** EPUB 2 NCX table of contents. */
  ncxPath?: string;
}

export function parsePackageDocument(bytes: Uint8Array, packagePath: string): PackageDocument {
  const root = parseXMLBytes(bytes, packagePath);
  if (root.name !== "package") {
    throw new EPUBError("invalidXML", `${packagePath}: root element is <${root.name}>, expected <package>`);
  }

  // Manifest
  const manifest: ManifestItem[] = [];
  const byID = new Map<string, ManifestItem>();
  for (const item of root.first("manifest")?.all("item") ?? []) {
    const id = item.attr("id");
    const href = item.attr("href");
    const resolved = id !== undefined && href !== undefined ? resolveHref(href, packagePath) : null;
    if (id === undefined || !resolved || byID.has(id)) continue;
    const entry: ManifestItem = {
      id,
      path: resolved.path,
      mediaType: item.attr("media-type")?.toLowerCase() ?? guessMediaType(resolved.path),
      properties: tokens(item.attr("properties")),
    };
    byID.set(id, entry);
    manifest.push(entry);
  }

  // Spine
  const spineElement = root.first("spine");
  const spine: SpineItem[] = [];
  for (const itemref of spineElement?.all("itemref") ?? []) {
    const idref = itemref.attr("idref");
    const item = idref !== undefined ? byID.get(idref) : undefined;
    if (idref === undefined || !item) continue;
    spine.push({
      idref,
      path: item.path,
      mediaType: item.mediaType,
      isLinear: itemref.attr("linear")?.toLowerCase() !== "no",
      properties: tokens(itemref.attr("properties")),
    });
  }
  if (!spine.length) throw new EPUBError("emptySpine");

  const progression = spineElement?.attr("page-progression-direction");
  const readingDirection: ReadingDirection = progression === "ltr" || progression === "rtl" ? progression : "default";

  const metadataElement = root.first("metadata");
  const ncxID = spineElement?.attr("toc");
  const ncxPath =
    (ncxID !== undefined ? byID.get(ncxID)?.path : undefined) ??
    manifest.find((item) => item.mediaType === "application/x-dtbncx+xml")?.path;

  return {
    version: root.attr("version") ?? "2.0",
    metadata: parseMetadata(metadataElement, root.attr("unique-identifier")),
    manifest,
    spine,
    readingDirection,
    coverPath: findCover(metadataElement, manifest, byID),
    navPath: manifest.find((item) => item.properties.has("nav"))?.path,
    ncxPath,
  };
}

function parseMetadata(metadata: XElement | undefined, uniqueIdentifierID: string | undefined): Metadata {
  if (!metadata) return { title: "Untitled", authors: [], subjects: [] };

  // EPUB 3 attaches extra facts to elements with <meta refines="#id" property="…">.
  const refinements = new Map<string, Map<string, string>>();
  for (const meta of metadata.descendants("meta")) {
    const refines = meta.attr("refines");
    const property = meta.attr("property");
    if (refines === undefined || property === undefined) continue;
    const id = refines.startsWith("#") ? refines.slice(1) : refines;
    if (!refinements.has(id)) refinements.set(id, new Map());
    refinements.get(id)!.set(property, meta.collapsedText);
  }
  const refinement = (element: XElement, property: string) => {
    const id = element.attr("id");
    return id !== undefined ? refinements.get(id)?.get(property) : undefined;
  };
  const texts = (name: string) => metadata.descendants(name).map((e) => e.collapsedText).filter(Boolean);

  // Title: prefer the one refined as title-type "main", else the first.
  const titles = metadata.descendants("title").filter((e) => e.collapsedText);
  const mainTitle = titles.find((t) => refinement(t, "title-type") === "main") ?? titles[0];

  // Authors: creators whose role is absent or "aut" (EPUB 2 opf:role or EPUB 3 refinement).
  const creators = metadata.descendants("creator").filter((e) => e.collapsedText);
  const authors = creators.filter((creator) => {
    const role = creator.attr("role") ?? refinement(creator, "role");
    return role === undefined || role === "aut";
  });

  const identifiers = metadata.descendants("identifier");
  const uniqueIdentifier =
    identifiers.find((i) => i.attr("id") !== undefined && i.attr("id") === uniqueIdentifierID) ?? identifiers[0];

  const result: Metadata = {
    title: mainTitle?.collapsedText ?? "Untitled",
    authors: (authors.length ? authors : creators).map((e) => e.collapsedText),
    subjects: texts("subject"),
  };
  const optional = {
    language: texts("language")[0],
    identifier: uniqueIdentifier?.collapsedText,
    publisher: texts("publisher")[0],
    date: texts("date")[0],
    description: texts("description")[0],
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) (result as unknown as Record<string, string>)[key] = value;
  }
  return result;
}

function findCover(
  metadata: XElement | undefined,
  manifest: ManifestItem[],
  byID: Map<string, ManifestItem>,
): string | undefined {
  const isImage = (item: ManifestItem) => item.mediaType.startsWith("image/");

  // 1. EPUB 3: properties="cover-image"
  const epub3 = manifest.find((item) => item.properties.has("cover-image"));
  if (epub3) return epub3.path;
  // 2. EPUB 2: <meta name="cover" content="item-id"/>
  const id = metadata?.descendants("meta").find((m) => m.attr("name") === "cover")?.attr("content");
  const epub2 = id !== undefined ? byID.get(id) : undefined;
  if (epub2 && isImage(epub2)) return epub2.path;
  // 3. Heuristic: an image whose id or file name mentions "cover".
  return manifest.find(
    (item) => isImage(item) && (item.id.toLowerCase().includes("cover") || item.path.toLowerCase().includes("cover")),
  )?.path;
}

function tokens(value: string | undefined): Set<string> {
  return new Set((value ?? "").split(/\s+/).filter(Boolean));
}
