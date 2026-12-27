// Ports of AnnotationTests.swift (anchors, bookmarks on the page, chapter highlights), plus
// storage: annotations are kept per book, deleted with the book, and tidied if orphaned.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Library } from "../../src/library/library";
import {
  Anchor,
  bookmarksOnPage,
  canHighlightSelection,
  canRemoveHighlight,
  chapterHighlights,
  highlightText,
  readingOrder,
  type Annotation,
} from "../../src/reader/annotations";
import { closeDB, deleteAnnotations, getAnnotations, putAnnotation, storedIds } from "../../src/storage/db";

let next = 0;
function annotation(over: Partial<Annotation>): Annotation {
  return {
    id: `a${next++}`,
    bookID: "book",
    kind: "bookmark",
    createdAt: 0,
    spineIndex: 3,
    text: "t",
    chapterTitle: "c",
    progression: 0,
    ...over,
  };
}

describe("anchors", () => {
  it("orders by document position, numerically", () => {
    expect(Anchor.compare("0/5/0:10", "0/5/0:11")).toBeLessThan(0);
    expect(Anchor.compare("0/5/0:10", "0/5/0:10")).toBe(0);
    expect(Anchor.compare("0/12/0:0", "0/5/0:900")).toBeGreaterThan(0); // numeric, not string order
    expect(Anchor.compare("0/5/0:99", "0/6:0")).toBeLessThan(0);
  });

  it("compares element boundaries with nodes inside them", () => {
    // "Before child 3 of 0/5" comes before anything inside child 3, and after child 2.
    expect(Anchor.compare("0/5:3", "0/5/3/0:0")).toBeLessThan(0);
    expect(Anchor.compare("0/5/3/0:0", "0/5:3")).toBeGreaterThan(0);
    expect(Anchor.compare("0/5:4", "0/5/3/0:7")).toBeGreaterThan(0);
    expect(Anchor.compare(":2", "1/0:0")).toBeGreaterThan(0); // body-level boundary
  });

  it("tells whether an anchor is on a page", () => {
    expect(Anchor.isWithin("0/5/0:10", "0/5/0:10", "0/9/0:0")).toBe(true);
    expect(Anchor.isWithin("0/9/0:0", "0/5/0:10", "0/9/0:0")).toBe(false); // end is exclusive
    expect(Anchor.isWithin("0/99/0:0", "0/5/0:10", undefined)).toBe(true); // last page
    expect(Anchor.isWithin("0/4/0:0", "0/5/0:10", undefined)).toBe(false);
  });

  it("rejects malformed anchors", () => {
    expect(Anchor.parse("0/x:1")).toBeNull();
    expect(Anchor.parse("0/1")).toBeNull();
    expect(Anchor.parse("0/1:2:3")).toBeNull();
    expect(Anchor.parse("0/1:2")).toEqual({ path: [0, 1], offset: 2 });
  });
});

describe("bookmarks on the page", () => {
  it("finds the page's bookmark, still after a small re-layout, and not on the next page", () => {
    const bookmark = annotation({ anchor: "0/10/0:0", text: "It was a dark and stormy night" });
    expect(bookmarksOnPage([bookmark], 3, { start: "0/10/0:0", end: "0/20/0:0", snippet: "" })).toEqual([bookmark]);
    // A re-layout moves the page start a little earlier…
    expect(bookmarksOnPage([bookmark], 3, { start: "0/9/0:400", end: "0/18/0:0", snippet: "" })).toEqual([bookmark]);
    // …but the next page, another chapter, or nothing on screen yet, don't have it.
    expect(bookmarksOnPage([bookmark], 3, { start: "0/20/0:0", end: "0/30/0:0", snippet: "" })).toEqual([]);
    expect(bookmarksOnPage([bookmark], 4, { start: "0/10/0:0", end: "0/20/0:0", snippet: "" })).toEqual([]);
    expect(bookmarksOnPage([bookmark], 3, null)).toEqual([]);
  });

  it("matches a bookmark on a page without text only to such a page", () => {
    const imagePage = annotation({ anchor: undefined, text: "" });
    expect(bookmarksOnPage([imagePage], 3, { snippet: "" })).toEqual([imagePage]);
    expect(bookmarksOnPage([imagePage], 3, { start: "0/1/0:0", snippet: "" })).toEqual([]);
  });
});

describe("highlights", () => {
  it("lists the chapter's highlights in reading order, for the page", () => {
    const list = [
      annotation({ kind: "highlight", spineIndex: 3, anchor: "0/40/0:0", endAnchor: "0/40/0:9" }),
      annotation({ kind: "highlight", spineIndex: 3, anchor: "0/12/0:0", endAnchor: "0/12/0:9" }),
      annotation({ kind: "highlight", spineIndex: 5, anchor: "0/1/0:0", endAnchor: "0/1/0:9" }),
      annotation({ kind: "bookmark", spineIndex: 3, anchor: "0/2/0:0" }),
    ];
    const sorted = list.filter((a) => a.kind === "highlight").sort(readingOrder);
    expect(sorted.map((a) => a.anchor)).toEqual(["0/12/0:0", "0/40/0:0", "0/1/0:0"]);
    expect(chapterHighlights(sorted, 3).map((h) => h.start)).toEqual(["0/12/0:0", "0/40/0:0"]);
  });

  it("offers Highlight for a fresh selection and Remove Highlight inside one", () => {
    expect(canHighlightSelection({ active: true, highlights: [] })).toBe(true);
    expect(canRemoveHighlight({ active: true, highlights: [] })).toBe(false);
    expect(canHighlightSelection({ active: true, highlights: ["h"] })).toBe(false);
    expect(canRemoveHighlight({ active: true, highlights: ["h"] })).toBe(true);
    expect(canHighlightSelection({ active: false, highlights: [] })).toBe(false);
  });

  it("saves highlighted text tidily", () => {
    expect(highlightText("  Alice\n  was   here ")).toBe("Alice was here");
    expect(highlightText("x".repeat(3000))).toHaveLength(2000);
  });
});

describe("storing annotations", () => {
  beforeEach(async () => {
    await closeDB();
    globalThis.indexedDB = new IDBFactory();
  });

  it("keeps annotations per book and deletes them", async () => {
    const mine = annotation({ bookID: "b1" });
    const other = annotation({ bookID: "b2" });
    await putAnnotation(mine);
    await putAnnotation(other);
    expect(await getAnnotations("b1")).toEqual([mine]);
    await deleteAnnotations([mine.id]);
    expect(await getAnnotations("b1")).toEqual([]);
    expect(await getAnnotations("b2")).toEqual([other]);
  });

  it("deletes a book's bookmarks and highlights with the book, and tidies orphans", async () => {
    const library = new Library({
      readPDF: () => Promise.reject(new Error("unused")),
      makeThumbnail: async () => null,
    });
    const file = new File([readFileSync(join(import.meta.dirname, "../fixtures/alice-epub3.epub"))], "alice.epub");
    const { record } = await library.importBook(file);
    await putAnnotation(annotation({ bookID: record.id }));
    await putAnnotation(annotation({ bookID: record.id, kind: "highlight", anchor: "0:0", endAnchor: "0:1" }));
    await putAnnotation(annotation({ bookID: "gone" })); // a book that's no longer there
    expect((await storedIds()).annotationBooks.sort()).toEqual(["gone", record.id].sort());

    expect((await library.reconcile()).annotations).toBe(1);
    expect(await getAnnotations("gone")).toEqual([]);
    expect(await getAnnotations(record.id)).toHaveLength(2);

    await library.delete(record.id);
    expect(await getAnnotations(record.id)).toEqual([]);
    expect((await storedIds()).annotationBooks).toEqual([]);
  });
});
