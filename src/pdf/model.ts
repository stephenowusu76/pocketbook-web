// The PDF reader's rules, without a page on screen. Ports of the native app's PDFReaderModel.swift
// (PDFAnchor, PDFHighlightSpan, progress, outline sections).

import type { Annotation } from "../reader/annotations";

// MARK: - Page text

/**
 * A page's text as search and highlights count it: PDF.js's text items joined, each followed by a
 * newline when it ends a line. `starts[i]` is where item i begins, so a position in a text-layer
 * span (one per item) converts to a character offset and back.
 */
export interface PageText {
  text: string;
  starts: number[];
}

export function pageText(items: readonly { str: string; hasEOL?: boolean }[]): PageText {
  let text = "";
  const starts: number[] = [];
  for (const item of items) {
    starts.push(text.length);
    text += item.str;
    if (item.hasEOL) text += "\n";
  }
  return { text, starts };
}

/** The item a character offset falls in, and the offset within that item's string. */
export function itemAt(page: PageText, itemLengths: readonly number[], offset: number): { item: number; offset: number } | null {
  for (let i = page.starts.length - 1; i >= 0; i--) {
    if (page.starts[i] <= offset) {
      // A position in the newline after an item maps to the item's end.
      return { item: i, offset: Math.min(offset - page.starts[i], itemLengths[i]) };
    }
  }
  return page.starts.length ? { item: 0, offset: 0 } : null;
}

// MARK: - Where highlights are

/** Characters [start, end) on a page, in its `pageText`. */
export interface PDFTextRange {
  page: number;
  start: number;
  end: number;
}

/**
 * How a PDF highlight is kept in an Annotation: the start page is its `spineIndex`, the start
 * character is `anchor` (":120") and the end is `endAnchor` ("4:310", the page and the character
 * after the last one). The start's form sorts with Anchor.compare, so highlights and bookmarks list
 * in reading order like EPUB ones.
 */
export const PDFAnchor = {
  start: (character: number) => `:${character}`,
  end: (page: number, character: number) => `${page}:${character}`,
  characterOfStart(anchor: string | undefined): number | null {
    return anchor && /^:\d+$/.test(anchor) ? Number(anchor.slice(1)) : null;
  },
  parseEnd(anchor: string | undefined): { page: number; character: number } | null {
    const match = /^(\d+):(\d+)$/.exec(anchor ?? "");
    return match ? { page: Number(match[1]), character: Number(match[2]) } : null;
  },
};

/** A highlight's text, from (startPage, startCharacter) up to, not including, (endPage, endCharacter). */
export interface PDFHighlightSpan {
  id: string;
  startPage: number;
  startCharacter: number;
  endPage: number;
  endCharacter: number;
}

export function highlightSpan(annotation: Annotation): PDFHighlightSpan | null {
  if (annotation.kind !== "highlight") return null;
  const start = PDFAnchor.characterOfStart(annotation.anchor);
  const end = PDFAnchor.parseEnd(annotation.endAnchor);
  if (start === null || !end) return null;
  if (annotation.spineIndex > end.page || (annotation.spineIndex === end.page && start >= end.character)) return null;
  return { id: annotation.id, startPage: annotation.spineIndex, startCharacter: start, endPage: end.page, endCharacter: end.character };
}

/** The part of a highlight on one page, as [start, end) characters, or null if none of it is. */
export function spanOnPage(span: PDFHighlightSpan, page: number, pageLength: number): { start: number; end: number } | null {
  if (page < span.startPage || page > span.endPage) return null;
  const start = page === span.startPage ? span.startCharacter : 0;
  const end = page === span.endPage ? span.endCharacter : pageLength;
  return end > start ? { start, end } : null;
}

/** Does any of `ranges` share a character with this highlight? */
export function overlaps(span: PDFHighlightSpan, ranges: readonly PDFTextRange[]): boolean {
  return ranges.some((r) => {
    if (r.page < span.startPage || r.page > span.endPage) return false;
    const low = r.page === span.startPage ? span.startCharacter : 0;
    const high = r.page === span.endPage ? span.endCharacter : Infinity;
    return r.start < high && r.end > low;
  });
}

// MARK: - Progress and sections

/** Whole-document progress: 0 on the first page, 1 on the last. */
export function pdfProgression(page: number, within: number, pageCount: number): number {
  if (pageCount <= 1) return Math.min(1, Math.max(0, within));
  return Math.min(1, Math.max(0, (page + within) / (pageCount - 1)));
}

/** An outline entry: where it leads (a page index, if anywhere in this document). */
export interface OutlineNode {
  title: string;
  page: number | null;
  children: OutlineNode[];
}

/** Every entry that leads to a page, in outline order. */
export function flattenOutline(nodes: readonly OutlineNode[]): { page: number; title: string }[] {
  return nodes.flatMap((node) => [...(node.page !== null ? [{ page: node.page, title: node.title }] : []), ...flattenOutline(node.children)]);
}

/** The outline entry a page falls under: the last one starting on or before it. */
export function sectionTitle(sections: readonly { page: number; title: string }[], page: number): string | null {
  let best: { page: number; title: string } | null = null;
  for (const entry of sections) {
    if (entry.page <= page && entry.page >= (best?.page ?? 0)) best = entry;
  }
  return best?.title ?? null;
}

/** "Page 12 · Introduction". */
export function pageHeading(sections: readonly { page: number; title: string }[], page: number): string {
  const section = sectionTitle(sections, page);
  return section ? `Page ${page + 1} · ${section}` : `Page ${page + 1}`;
}

/** Whitespace collapsed and trimmed (bookmark snippets, highlight text). */
export function collapsed(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
