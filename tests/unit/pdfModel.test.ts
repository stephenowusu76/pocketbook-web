// The PDF reader's rules: ports of PDFTests.swift's progress and highlight-overlap tests, plus page
// text, anchors and sections.

import { describe, expect, it } from "vitest";
import {
  flattenOutline,
  highlightSpan,
  itemAt,
  overlaps,
  pageHeading,
  pageText,
  PDFAnchor,
  pdfProgression,
  sectionTitle,
  spanOnPage,
  type PDFHighlightSpan,
} from "../../src/pdf/model";
import type { Annotation } from "../../src/reader/annotations";

describe("page text", () => {
  it("joins items, with newlines at line ends, and finds items by offset", () => {
    const page = pageText([{ str: "Hello", hasEOL: true }, { str: "big " }, { str: "world" }]);
    expect(page.text).toBe("Hello\nbig world");
    expect(page.starts).toEqual([0, 6, 10]);
    const lengths = [5, 4, 5];
    expect(itemAt(page, lengths, 0)).toEqual({ item: 0, offset: 0 });
    expect(itemAt(page, lengths, 5)).toEqual({ item: 0, offset: 5 }); // the newline maps to the item's end
    expect(itemAt(page, lengths, 7)).toEqual({ item: 1, offset: 1 });
    expect(itemAt(page, lengths, 12)).toEqual({ item: 2, offset: 2 });
    expect(itemAt(pageText([]), [], 3)).toBeNull();
  });
});

describe("anchors and highlights", () => {
  const annotation = (over: Partial<Annotation>): Annotation => ({
    id: "h",
    bookID: "b",
    kind: "highlight",
    createdAt: 0,
    spineIndex: 2,
    anchor: PDFAnchor.start(10),
    endAnchor: PDFAnchor.end(3, 5),
    text: "t",
    chapterTitle: "c",
    progression: 0,
    ...over,
  });

  it("reads a highlight from its annotation, rejecting broken ones", () => {
    expect(highlightSpan(annotation({}))).toEqual({ id: "h", startPage: 2, startCharacter: 10, endPage: 3, endCharacter: 5 });
    expect(highlightSpan(annotation({ kind: "bookmark" }))).toBeNull();
    expect(highlightSpan(annotation({ anchor: "0/1:2" }))).toBeNull(); // an EPUB anchor
    expect(highlightSpan(annotation({ endAnchor: "2:10" }))).toBeNull(); // empty
    expect(highlightSpan(annotation({ endAnchor: "1:99" }))).toBeNull(); // ends before it starts
  });

  it("overlaps only its own characters", () => {
    // Page 2 from character 10, to page 3 before character 5.
    const span: PDFHighlightSpan = { id: "h", startPage: 2, startCharacter: 10, endPage: 3, endCharacter: 5 };
    expect(overlaps(span, [{ page: 2, start: 0, end: 10 }])).toBe(false); // ends just before
    expect(overlaps(span, [{ page: 2, start: 9, end: 11 }])).toBe(true);
    expect(overlaps(span, [{ page: 2, start: 500, end: 501 }])).toBe(true); // rest of page 2
    expect(overlaps(span, [{ page: 3, start: 0, end: 1 }])).toBe(true);
    expect(overlaps(span, [{ page: 3, start: 5, end: 9 }])).toBe(false); // starts just after
    expect(overlaps(span, [{ page: 1, start: 0, end: 999 }])).toBe(false);
    expect(overlaps(span, [{ page: 4, start: 0, end: 9 }, { page: 3, start: 4, end: 6 }])).toBe(true);
  });

  it("splits a highlight across the pages it covers", () => {
    const span: PDFHighlightSpan = { id: "h", startPage: 2, startCharacter: 10, endPage: 4, endCharacter: 5 };
    expect(spanOnPage(span, 1, 100)).toBeNull();
    expect(spanOnPage(span, 2, 100)).toEqual({ start: 10, end: 100 });
    expect(spanOnPage(span, 3, 80)).toEqual({ start: 0, end: 80 });
    expect(spanOnPage(span, 4, 100)).toEqual({ start: 0, end: 5 });
    expect(spanOnPage(span, 5, 100)).toBeNull();
  });
});

describe("progress and sections", () => {
  it("runs progress from the first page to the last", () => {
    expect(pdfProgression(0, 0, 10)).toBe(0);
    expect(pdfProgression(9, 0, 10)).toBe(1);
    expect(pdfProgression(4, 0.5, 10)).toBe(0.5);
    expect(pdfProgression(9, 1, 10)).toBe(1); // clamped
    expect(pdfProgression(0, 0.4, 1)).toBe(0.4); // a one-page PDF goes by position on the page
  });

  it("names the section each page falls under", () => {
    const sections = flattenOutline([
      { title: "Opening", page: 0, children: [] },
      { title: "Middle", page: 1, children: [{ title: "Nested", page: 2, children: [] }] },
      { title: "Heading only", page: null, children: [] },
      { title: "Ending", page: 3, children: [] },
    ]);
    expect(sections.map((s) => s.title)).toEqual(["Opening", "Middle", "Nested", "Ending"]);
    expect(sectionTitle(sections, 0)).toBe("Opening");
    expect(sectionTitle(sections, 2)).toBe("Nested");
    expect(sectionTitle(sections, 7)).toBe("Ending");
    expect(sectionTitle([], 3)).toBeNull();
    expect(pageHeading(sections, 2)).toBe("Page 3 · Nested");
    expect(pageHeading([], 2)).toBe("Page 3");
  });
});
