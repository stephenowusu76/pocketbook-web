// Port of LocationTests.swift.

import { describe, expect, it } from "vitest";
import { Book } from "../../src/engine/book";
import { makeLocation, parseLocation } from "../../src/engine/location";
import { flattenTOC } from "../../src/engine/model";
import { fixture } from "./support";

describe("Location", () => {
  it("clamps values", () => {
    expect(makeLocation(-3, 2).spineIndex).toBe(0);
    expect(makeLocation(0, 2).progression).toBe(1);
    expect(makeLocation(0, -1).progression).toBe(0);
    expect(makeLocation(0, NaN).progression).toBe(0);
  });

  it("reads positions saved before anchors existed, and round-trips anchored ones", () => {
    const old = parseLocation('{"spineIndex":3,"progression":0.25}');
    expect(old).toEqual(makeLocation(3, 0.25));
    expect(old?.anchor).toBeUndefined();

    const anchored = makeLocation(1, 0.5, undefined, "4/1/0:23");
    expect(parseLocation(JSON.stringify(anchored))).toEqual(anchored);
    expect(parseLocation("not json")).toBeNull();
    expect(parseLocation({ progression: 0.5 })).toBeNull();
  });

  it("covers the whole book with total progression", async () => {
    const book = await Book.open(fixture("frankenstein-epub3"));
    const last = book.spine.length - 1;
    expect(book.totalProgression(makeLocation(0, 0))).toBe(0);
    expect(book.totalProgression(makeLocation(last, 1))).toBe(1);

    // Moving forward never moves progress backward.
    let previous = -1;
    for (let i = 0; i <= last; i++) {
      for (const p of [0, 0.5, 1]) {
        const t = book.totalProgression(makeLocation(i, p));
        expect(t).toBeGreaterThanOrEqual(previous);
        previous = t;
      }
    }
  });

  it("finds the location at a total progression (the inverse)", async () => {
    const book = await Book.open(fixture("frankenstein-epub3"));
    for (let step = 0; step <= 20; step++) {
      const fraction = step * 0.05;
      const location = book.locationAtTotalProgression(fraction);
      expect(Math.abs(book.totalProgression(location) - fraction)).toBeLessThan(1e-9);
    }
  });

  it("maps TOC entries to locations", async () => {
    const book = await Book.open(fixture("alice-epub3"));
    const chapter1 = flattenTOC(book.toc).find((e) => e.title.startsWith("CHAPTER I."))!;
    const location = book.locationOf(chapter1.href!)!;
    expect(location.spineIndex).toBeGreaterThan(0);
    expect(location.fragment).toBeDefined();
  });
});
