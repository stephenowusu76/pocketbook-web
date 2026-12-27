// Port of SearchTests.swift.

import { describe, expect, it } from "vitest";
import { Book } from "../../src/engine/book";
import { fixture, SyntheticEPUB } from "./support";

async function book(chapters: string[]): Promise<Book> {
  const items = chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`);
  const refs = chapters.map((_, i) => `<itemref idref="c${i}"/>`);
  const files = chapters.map(
    (body, i) =>
      [
        `OEBPS/c${i}.xhtml`,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title><style>p { color: red }</style></head>
<body>${body}</body></html>`,
      ] as [string, string],
  );
  return Book.open(await SyntheticEPUB.make({ opf: SyntheticEPUB.opf({ manifest: items.join(""), spine: refs.join("") }), files }));
}

describe("search", () => {
  it("finds matches across elements and line breaks", async () => {
    const b = await book([
      "<p>The <i>Time</i>\n   Machine is here.</p><p>No match.</p>",
      "<p>A time machine, and the TIME&nbsp;MACHINE.</p>",
    ]);
    const results = await b.search("time machine");
    expect(results.map((r) => r.spineIndex)).toEqual([0, 1, 1]);
    expect(results.map((r) => r.occurrence)).toEqual([0, 0, 1]);
    expect(results[0].match).toBe("Time Machine");
    expect(results[2].match).toBe("TIME MACHINE");
  });

  it("gives offsets into the body text", async () => {
    const b = await book(["<h1>Caf&eacute;</h1><p>One caf&eacute; &mdash; two cafés.</p>"]);
    const text = await b.bodyText(0);
    const results = await b.search("café");
    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(text.slice(result.offset, result.offset + result.length).toLowerCase()).toBe("café");
    }
    // Head content (title, styles) isn't part of the body text.
    expect(text).not.toContain("color");
  });

  it("counts offsets in UTF-16 code units, as the browser does", async () => {
    const b = await book(["<p>\u{1F600} emoji then needle</p>"]);
    const [result] = await b.search("needle");
    expect((await b.bodyText(0)).slice(result.offset, result.offset + result.length)).toBe("needle");
    expect(result.offset).toBe("\u{1F600} emoji then ".length); // the emoji counts as 2
  });

  it("shows context in snippets", async () => {
    const words = Array.from({ length: 60 }, (_, i) => `word${i + 1}`).join(" ");
    const b = await book([`<p>${words} needle ${words}</p>`]);
    const [result] = await b.search("needle");
    expect(result.before.startsWith("…")).toBe(true);
    expect(result.before.endsWith("word60 ")).toBe(true);
    expect(result.after.startsWith(" word1 ")).toBe(true);
    expect(result.after.endsWith("…")).toBe(true);
    expect(result.progression).toBeGreaterThan(0.4);
    expect(result.progression).toBeLessThan(0.6);
  });

  it("handles blank and special-character queries literally", async () => {
    const b = await book(["<p>Price: $5.00 (approx.) [sic] a/b c-d</p>"]);
    expect(await b.search("   ")).toEqual([]);
    expect(await b.search("$5.00 (approx.)")).toHaveLength(1);
    expect(await b.search("[sic]")).toHaveLength(1);
    expect(await b.search(".*")).toEqual([]);
    expect(await b.search("a/b c-d")).toHaveLength(1);
  });

  it("stops between chapters when told to (a newer search has started)", async () => {
    const b = await Book.open(fixture("frankenstein-epub3"));
    const all = await b.search("the", 100_000);
    let chaptersSearched = 0;
    const stopped = await b.search("the", 100_000, () => ++chaptersSearched > 3);
    expect(stopped.length).toBeGreaterThan(0);
    expect(stopped.length).toBeLessThan(all.length);
    expect(Math.max(...stopped.map((r) => r.spineIndex))).toBeLessThan(3);
  });

  it("searches a real book, in order, and stops at the limit", async () => {
    const b = await Book.open(fixture("frankenstein-epub3"));
    const results = await b.search("Mont Blanc");
    expect(results.length).toBeGreaterThanOrEqual(5);
    const sorted = [...results].sort((x, y) => x.spineIndex - y.spineIndex || x.offset - y.offset);
    expect(results).toEqual(sorted);
    expect(await b.search("Mont Blanc", 2)).toHaveLength(2);
  });
});
