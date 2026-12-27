// Bookmarks and highlights. Ports of the native app's Annotation.swift (the model and Anchor) and
// ReaderModel+Annotations.swift (which bookmarks are on the page, which highlights to draw).

/** A highlight as the page script draws it. (Here rather than in page.ts so the service worker,
 *  which stores annotations, never pulls in DOM code.) */
export interface HighlightSpan {
  id: string;
  start: string;
  end: string;
}

export type AnnotationKind = "bookmark" | "highlight";

export interface Annotation {
  readonly id: string;
  /** The library book it belongs to; deleted with it. */
  readonly bookID: string;
  readonly kind: AnnotationKind;
  /** Milliseconds since 1970. */
  readonly createdAt: number;
  readonly spineIndex: number;
  /** Bookmark: the first character on the page. Highlight: start of the highlighted text. Absent
   *  for a bookmark on a page with no text (a full-page image). */
  readonly anchor?: string;
  /** Highlight only: end of the highlighted text. */
  readonly endAnchor?: string;
  /** Highlighted text, or the opening words of a bookmarked page. */
  readonly text: string;
  readonly chapterTitle: string;
  /** Whole-book progress at this point, 0…1, for display. */
  readonly progression: number;
}

// MARK: - Anchors

/**
 * Reader anchors, `"i/j/k:offset"`: child-node indices from <body> down to a node, then a
 * character offset (in a text node) or child index (in an element). Written by the page script.
 */
export const Anchor = {
  parse(anchor: string): { path: number[]; offset: number } | null {
    const parts = anchor.split(":");
    if (parts.length !== 2 || !/^\d+$/.test(parts[1])) return null;
    const path: number[] = [];
    for (const component of parts[0].split("/")) {
      if (component === "") continue;
      if (!/^\d+$/.test(component)) return null;
      path.push(Number(component));
    }
    return { path, offset: Number(parts[1]) };
  },

  /** Document order of two anchors in the same chapter: negative, zero or positive. */
  compare(a: string, b: string): number {
    const x = Anchor.parse(a);
    const y = Anchor.parse(b);
    if (!x || !y) return a < b ? -1 : a > b ? 1 : 0;
    const shared = Math.min(x.path.length, y.path.length);
    for (let i = 0; i < shared; i++) {
      if (x.path[i] !== y.path[i]) return x.path[i] < y.path[i] ? -1 : 1;
    }
    if (x.path.length === y.path.length) return Math.sign(x.offset - y.offset);
    // One node contains the other: compare the outer one's child offset with the branch the inner
    // one is under. A boundary before that child comes first.
    if (x.path.length < y.path.length) return x.offset <= y.path[x.path.length] ? -1 : 1;
    return y.offset <= x.path[y.path.length] ? 1 : -1;
  },

  /** Is `anchor` within [start, end)? No end means "to the end of the chapter". */
  isWithin(anchor: string, start: string, end?: string | null): boolean {
    if (Anchor.compare(anchor, start) < 0) return false;
    return !end || Anchor.compare(anchor, end) < 0;
  },
};

/** Reading order: by chapter, then position in the chapter; a bookmark without text comes first. */
export function readingOrder(a: Annotation, b: Annotation): number {
  if (a.spineIndex !== b.spineIndex) return a.spineIndex - b.spineIndex;
  if (a.anchor && b.anchor) return Anchor.compare(a.anchor, b.anchor);
  if (!a.anchor && b.anchor) return -1;
  if (a.anchor && !b.anchor) return 1;
  return 0;
}

// MARK: - What's on screen

/** What's on screen: anchors of its first character and of the first character after it (absent
 *  on a chapter's last page), and its opening words. */
export interface VisibleText {
  start?: string;
  end?: string;
  snippet: string;
}

/** Bookmarks on the page on screen. A bookmark stays "on" its page after a re-layout that moves
 *  the page's start a little, because it's matched by range, not by exact anchor. */
export function bookmarksOnPage(bookmarks: readonly Annotation[], spineIndex: number, visible: VisibleText | null): Annotation[] {
  if (!visible) return [];
  return bookmarks.filter((bookmark) => {
    if (bookmark.kind !== "bookmark" || bookmark.spineIndex !== spineIndex) return false;
    if (bookmark.anchor && visible.start) return Anchor.isWithin(bookmark.anchor, visible.start, visible.end);
    return !bookmark.anchor && !visible.start; // both "a page without text" in this chapter
  });
}

/** Highlights in a chapter, for the page to draw. */
export function chapterHighlights(highlights: readonly Annotation[], spineIndex: number): HighlightSpan[] {
  return highlights
    .filter((h) => h.kind === "highlight" && h.spineIndex === spineIndex && h.anchor && h.endAnchor)
    .map((h) => ({ id: h.id, start: h.anchor!, end: h.endAnchor! }));
}

/** The selection as the page last reported it. */
export interface SelectionState {
  active: boolean;
  /** Highlights the selection touches. */
  highlights: string[];
}

export const canHighlightSelection = (s: SelectionState) => s.active && s.highlights.length === 0;
export const canRemoveHighlight = (s: SelectionState) => s.highlights.length > 0;

/** Highlighted text as saved: whitespace collapsed, at most 2,000 characters. */
export function highlightText(selected: string): string {
  return selected.replace(/\s+/g, " ").trim().slice(0, 2000);
}
