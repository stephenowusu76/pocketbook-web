// The engine's body text must be exactly the browser's `document.body.textContent` for the same
// chapter: search offsets come from one and are found in the other. Every chapter of every fixture
// book, plus awkward synthetic pages, is parsed by the engine (in Node) and by the browser's own
// XHTML parser, and the two must match to the code unit.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { Book } from "../../src/engine/book";

const FIXTURES = ["alice-epub3", "alice-epub2", "time-machine-epub3", "frankenstein-epub3"];

const xhtml = (body: string, doctype = "") => `<?xml version="1.0" encoding="UTF-8"?>${doctype}
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title><style>p { color: red }</style></head><body>${body}</body></html>`;
const XHTML11 = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">`;

const SYNTHETIC: Record<string, string> = {
  "CRLF line endings": xhtml("<p>one\r\ntwo\rthree</p>\r\n<p>four</p>").replace(/\n/g, "\r\n"),
  "CDATA, comments and PIs": xhtml("<p>a<![CDATA[ <b> & ]]>b<!-- not text -->c<?pi x?>d</p>"),
  "character references": xhtml("<p>&#65;&#x42; &#x1F600; &amp;&lt;&gt;&quot;&apos;</p>"),
  "HTML entities under an XHTML 1.1 DOCTYPE": xhtml("<p>a&nbsp;b &mdash; c&hellip; &eacute;&rsquo;</p>", XHTML11),
  "emoji and combining marks": xhtml("<p>\u{1F600} café שלום</p>"),
  "whitespace-only text between blocks": xhtml("\n  <div>\n    <p>x</p>\n  </div>\n  "),
  "script and style text in the body": xhtml("<style>p{}</style><p>visible</p><script>var a = 1;</script>"),
  "attributes with entities": xhtml('<p title="a &amp; b&nbsp;c">t</p>', XHTML11),
  "SVG and MathML": xhtml(
    '<svg xmlns="http://www.w3.org/2000/svg"><text>svg text</text></svg><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>',
  ),
};

test("the engine's body text matches the browser's, for every fixture chapter", async ({ page }) => {
  await page.goto("about:blank");
  const cases: { name: string; markup: string; engine: string }[] = [];

  for (const name of FIXTURES) {
    const book = await Book.open(new Uint8Array(readFileSync(join(import.meta.dirname, "../fixtures", `${name}.epub`))));
    for (let i = 0; i < book.spine.length; i++) {
      cases.push({ name: `${name} ${book.spine[i].path}`, markup: await book.readText(book.spine[i].path), engine: await book.bodyText(i) });
    }
  }
  for (const [name, markup] of Object.entries(SYNTHETIC)) {
    const book = await Book.open(await syntheticBook(markup));
    cases.push({ name, markup, engine: await book.bodyText(0) });
  }

  const browser = await page.evaluate(
    (markups) =>
      markups.map((markup) => {
        const doc = new DOMParser().parseFromString(markup, "application/xhtml+xml");
        if (doc.getElementsByTagName("parsererror").length) return { error: doc.getElementsByTagName("parsererror")[0].textContent };
        return { text: doc.getElementsByTagNameNS("http://www.w3.org/1999/xhtml", "body")[0]?.textContent ?? "" };
      }),
    cases.map((c) => c.markup),
  );

  const mismatches = cases.flatMap((c, i) => {
    const result = browser[i];
    if ("error" in result) return [`${c.name}: the browser couldn't parse it: ${result.error?.slice(0, 120)}`];
    if (result.text === c.engine) return [];
    let at = 0;
    while (at < c.engine.length && c.engine[at] === result.text[at]) at++;
    return [`${c.name}: differs at ${at}: engine ${JSON.stringify(c.engine.slice(at, at + 30))} vs browser ${JSON.stringify(result.text.slice(at, at + 30))}`];
  });
  expect(mismatches).toEqual([]);
  expect(cases.length).toBeGreaterThan(50);
});

async function syntheticBook(chapter: string): Promise<Uint8Array> {
  const { writeZip } = await import("../../src/engine/zipWriter");
  return writeZip([
    { path: "mimetype", data: "application/epub+zip" },
    {
      path: "META-INF/container.xml",
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    {
      path: "c.opf",
      data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>t</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
    },
    { path: "c.xhtml", data: chapter },
  ]);
}
