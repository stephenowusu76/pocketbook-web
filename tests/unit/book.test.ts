// Port of BookTests.swift.

import { describe, expect, it } from "vitest";
import { Book } from "../../src/engine/book";
import { EPUBError, type EPUBErrorKind } from "../../src/engine/errors";
import { makeHref } from "../../src/engine/href";
import { flattenTOC } from "../../src/engine/model";
import { fixture, FIXTURES, SyntheticEPUB, testZip } from "./support";

async function failure(promise: Promise<unknown>): Promise<EPUBError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(EPUBError);
    return error as EPUBError;
  }
  throw new Error("expected an EPUBError");
}

const kind = async (promise: Promise<unknown>): Promise<EPUBErrorKind> => (await failure(promise)).kind;

describe("real books", () => {
  it.each(FIXTURES)("%s opens and is internally consistent", async (name) => {
    const book = await Book.open(fixture(name));

    expect(book.metadata.title).not.toBe("");
    expect(book.metadata.authors.length).toBeGreaterThan(0);
    expect(book.metadata.language).toBe("en");
    expect(book.spine.length).toBeGreaterThan(3);
    expect(book.toc.length).toBeGreaterThan(0);

    // Every chapter in the reading order can be loaded.
    for (const item of book.spine) {
      expect(await book.readText(item.path), item.path).toContain("<html");
    }

    // Every TOC link points at a chapter in the reading order.
    for (const entry of flattenTOC(book.toc)) {
      expect(entry.href, `${entry.title} has no link`).toBeDefined();
      expect(book.archive.has(entry.href!.path), entry.href!.path).toBe(true);
      expect(book.locationOf(entry.href!), `${entry.href!.path} not in spine`).not.toBeNull();
    }

    // The cover is a real JPEG.
    const cover = (await book.coverImage())!;
    expect([...cover.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });

  it("reads Alice (EPUB 3) metadata", async () => {
    const book = await Book.open(fixture("alice-epub3"));
    expect(book.version).toBe("3.0");
    expect(book.metadata.title).toBe("Alice's Adventures in Wonderland");
    expect(book.metadata.authors).toEqual(["Lewis Carroll"]);
    expect(book.metadata.identifier).toBe("http://www.gutenberg.org/11");
    expect(book.metadata.date).toBe("2008-06-27");
    expect(book.metadata.subjects).toContain("Fantasy fiction");
    expect(book.coverPath).toBe("OEBPS/7402354833213361015_cover.jpg");
    expect(book.mediaType(book.spine[0].path)).toBe("application/xhtml+xml");

    const titles = book.toc.map((e) => e.title);
    expect(titles).toContain("CHAPTER I. Down the Rabbit-Hole");
    expect(titles).toContain("CHAPTER XII. Alice’s Evidence");
  });

  it("reads EPUB 2 through its NCX, with the same contents as EPUB 3", async () => {
    const v2 = await Book.open(fixture("alice-epub2"));
    const v3 = await Book.open(fixture("alice-epub3"));
    expect(v2.version).toBe("2.0");
    expect(v2.metadata.title).toBe(v3.metadata.title);
    expect(v2.metadata.authors).toEqual(v3.metadata.authors);
    expect(v2.toc.map((e) => e.title)).toEqual(v3.toc.map((e) => e.title));
  });

  it("opens from a Blob as well as bytes", async () => {
    const book = await Book.open(new Blob([fixture("alice-epub3")]));
    expect(book.metadata.title).toBe("Alice's Adventures in Wonderland");
  });
});

describe("synthetic edge cases", () => {
  it("parses a nested nav with HTML entities and external links", async () => {
    const nav = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
  <nav epub:type="landmarks"><ol><li><a href="ch1.xhtml">Landmark</a></li></ol></nav>
  <nav epub:type="toc"><ol>
    <li><span>Part&nbsp;One &mdash; Start</span>
      <ol>
        <li><a href="ch1.xhtml#s1">Section <em>1</em></a></li>
        <li><a href="https://example.com">Website</a></li>
      </ol>
    </li>
    <li><a href="ch1.xhtml#end">The End</a></li>
  </ol></nav>
</body></html>`;
    const book = await Book.open(await SyntheticEPUB.simple({ nav }));

    expect(book.toc).toHaveLength(2);
    const part = book.toc[0];
    expect(part.title).toBe("Part One — Start"); // &nbsp; collapses to a space
    expect(part.href).toBeUndefined();
    expect(part.children.map((e) => e.title)).toEqual(["Section 1", "Website"]);
    expect(part.children[0].href).toEqual(makeHref("OEBPS/ch1.xhtml", "s1"));
    expect(part.children[1].href).toBeUndefined(); // external links are dropped, never followed
    expect(book.toc[1].href).toEqual(makeHref("OEBPS/ch1.xhtml", "end"));
  });

  it("falls back to a nested NCX", async () => {
    const ncx = `<?xml version="1.0"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>
  <navPoint id="a"><navLabel><text>Book One</text></navLabel><content src="ch1.xhtml"/>
    <navPoint id="b"><navLabel><text>Chapter 1</text></navLabel><content src="ch1.xhtml#c1"/></navPoint>
  </navPoint>
</navMap></ncx>`;
    const data = await SyntheticEPUB.make({
      opf: SyntheticEPUB.opf({
        version: "2.0",
        manifest: `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>`,
        spine: `<itemref idref="ch1"/>`,
        spineAttributes: `toc="ncx"`,
      }),
      files: [
        ["OEBPS/toc.ncx", ncx],
        ["OEBPS/ch1.xhtml", SyntheticEPUB.chapter],
      ],
    });
    const book = await Book.open(data);
    expect(book.toc).toEqual([
      {
        title: "Book One",
        href: makeHref("OEBPS/ch1.xhtml"),
        children: [{ title: "Chapter 1", href: makeHref("OEBPS/ch1.xhtml", "c1"), children: [] }],
      },
    ]);
  });

  it("still opens with a broken nav, with an empty TOC", async () => {
    const book = await Book.open(await SyntheticEPUB.simple({ nav: "<html><body><nav><ol><li>unclosed" }));
    expect(book.toc).toEqual([]);
    expect(book.spine).toHaveLength(1);
  });

  it("finds the package without container.xml", async () => {
    const data = await SyntheticEPUB.make({
      opf: SyntheticEPUB.opf({
        manifest: `<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>`,
        spine: `<itemref idref="ch1"/>`,
      }),
      files: [["OEBPS/ch1.xhtml", SyntheticEPUB.chapter]],
      container: false,
    });
    const book = await Book.open(data);
    expect(book.packagePath).toBe("OEBPS/content.opf");
    expect(book.metadata.title).toBe("Test Book");
  });

  it("throws missingPackageDocument without one", async () => {
    const data = await testZip([
      ["mimetype", "application/epub+zip"],
      ["readme.txt", "hi"],
    ]);
    expect(await kind(Book.open(data))).toBe("missingPackageDocument");
  });

  it("throws invalidXML for a malformed package, naming it", async () => {
    const error = await failure(Book.open(await SyntheticEPUB.make({ opf: "<package><metadata>" })));
    expect(error.kind).toBe("invalidXML");
    expect(error.detail).toMatch(/^OEBPS\/content\.opf/);
  });

  it("throws emptySpine", async () => {
    expect(await kind(Book.open(await SyntheticEPUB.make({ opf: SyntheticEPUB.opf({ manifest: "", spine: "" }) })))).toBe(
      "emptySpine",
    );
  });

  it("skips spine items with missing files or unknown ids", async () => {
    const data = await SyntheticEPUB.make({
      opf: SyntheticEPUB.opf({
        manifest: `<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="ghost" href="ghost.xhtml" media-type="application/xhtml+xml"/>`,
        spine: `<itemref idref="ghost"/><itemref idref="nope"/><itemref idref="ch1" linear="no"/>`,
      }),
      files: [["OEBPS/ch1.xhtml", SyntheticEPUB.chapter]],
    });
    const book = await Book.open(data);
    expect(book.spine.map((s) => s.path)).toEqual(["OEBPS/ch1.xhtml"]);
    expect(book.spine[0].isLinear).toBe(false);
  });

  it("drops manifest paths that escape the archive, and remote ones", async () => {
    const data = await SyntheticEPUB.make({
      opf: SyntheticEPUB.opf({
        manifest: `<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="evil" href="../../../etc/passwd" media-type="text/plain"/>
<item id="remote" href="https://example.com/font.woff" media-type="font/woff"/>`,
        spine: `<itemref idref="ch1"/>`,
      }),
      files: [["OEBPS/ch1.xhtml", SyntheticEPUB.chapter]],
    });
    const book = await Book.open(data);
    expect(book.manifest.map((m) => m.id)).toEqual(["ch1"]);
  });

  it("uses EPUB 3 refinements to pick the main title and the authors", async () => {
    const metadata = `<dc:title id="t1">The Subtitle</dc:title>
<dc:title id="t2">The Real Title</dc:title>
<meta refines="#t2" property="title-type">main</meta>
<dc:creator id="c1">Ed Itor</dc:creator>
<meta refines="#c1" property="role" scheme="marc:relators">edt</meta>
<dc:creator id="c2">Ann Author</dc:creator>
<meta refines="#c2" property="role" scheme="marc:relators">aut</meta>
<dc:identifier id="other">isbn-123</dc:identifier>
<dc:identifier id="uid">urn:uuid:42</dc:identifier>
<meta name="cover" content="img"/>`;
    const data = await SyntheticEPUB.make({
      opf: SyntheticEPUB.opf({
        metadata,
        manifest: `<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="img" href="images/front.png" media-type="image/png"/>`,
        spine: `<itemref idref="ch1"/>`,
        spineAttributes: `page-progression-direction="rtl"`,
      }),
      files: [
        ["OEBPS/ch1.xhtml", SyntheticEPUB.chapter],
        ["OEBPS/images/front.png", "png"],
      ],
    });
    const book = await Book.open(data);
    expect(book.metadata.title).toBe("The Real Title");
    expect(book.metadata.authors).toEqual(["Ann Author"]);
    expect(book.metadata.identifier).toBe("urn:uuid:42");
    expect(book.coverPath).toBe("OEBPS/images/front.png"); // EPUB 2 style <meta name="cover">
    expect(book.readingDirection).toBe("rtl");
  });

  describe("DRM", () => {
    const encryption = (algorithm: string) => `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/>
  <enc:CipherData><enc:CipherReference URI="OEBPS/ch1.xhtml"/></enc:CipherData></enc:EncryptedData>
</encryption>`;

    it("refuses encrypted books", async () => {
      const data = await SyntheticEPUB.simple({
        extraFiles: [["META-INF/encryption.xml", encryption("http://www.w3.org/2001/04/xmlenc#aes128-cbc")]],
      });
      expect(await kind(Book.open(data))).toBe("drmProtected");
    });

    it("refuses FairPlay books", async () => {
      const data = await SyntheticEPUB.simple({ extraFiles: [["META-INF/sinf.xml", "<sinf/>"]] });
      expect(await kind(Book.open(data))).toBe("drmProtected");
    });

    it("refuses a book whose encryption.xml can't be read", async () => {
      const data = await SyntheticEPUB.simple({ extraFiles: [["META-INF/encryption.xml", "<encryption>"]] });
      expect(await kind(Book.open(data))).toBe("drmProtected");
    });

    it("allows font obfuscation", async () => {
      const data = await SyntheticEPUB.simple({
        extraFiles: [["META-INF/encryption.xml", encryption("http://www.idpf.org/2008/embedding")]],
      });
      expect((await Book.open(data)).spine).toHaveLength(1);
    });
  });
});
