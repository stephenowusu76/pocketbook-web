// Port of RobustnessTests.swift: malformed and hostile input must fail with an EPUBError (or
// open, if it's still readable), never throw anything else, hang or exhaust memory.

import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { Book } from "../../src/engine/book";
import { EPUBError } from "../../src/engine/errors";
import { makeLocation } from "../../src/engine/location";
import { flattenTOC } from "../../src/engine/model";
import { ZipArchive } from "../../src/engine/zip";
import { fixture, FIXTURES, rawZip, SeededRandom, SyntheticEPUB, testZip } from "./support";

/** Opens and reads everything a reader would: metadata, every chapter, cover, TOC, search.
 *  Returns whether the book opened. EPUBErrors are fine; anything else fails the test. */
async function exercise(data: Uint8Array): Promise<boolean> {
  let book: Book;
  try {
    book = await Book.open(data);
  } catch (error) {
    if (!(error instanceof EPUBError)) throw error;
    return false;
  }
  void book.metadata.title;
  flattenTOC(book.toc).map((e) => e.title);
  await book.coverImage();
  for (let index = 0; index < book.spine.length; index++) {
    await book.read(book.spine[index].path).catch(expectEPUBError);
    await book.bodyText(index).catch(expectEPUBError);
    book.totalProgression(makeLocation(index, 0.5));
  }
  await book.search("the", 20);
  book.locationAtTotalProgression(0.5);
  return true;
}

function expectEPUBError(error: unknown) {
  if (!(error instanceof EPUBError)) throw error;
}

describe("fuzzing", () => {
  // Random byte damage to real books: flipped bytes, truncation, duplicated spans. Aimed half of
  // the time at the ZIP structure (central directory) rather than the data.
  it.each(FIXTURES)(
    "damaged copies of %s fail cleanly",
    async (name) => {
      const original = fixture(name);
      const random = new SeededRandom([...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7));
      let opened = 0;
      for (let round = 0; round < 150; round++) {
        let data = original.slice();
        for (let i = random.int(1, 6); i > 0; i--) data = damageBytes(data, random, random.bool());
        if (await exercise(data)) opened++;
      }
      // Not a requirement: most damage to compressed data is caught by the CRC check, so some
      // books still open and get fully exercised.
      console.log(`${name}: ${opened}/150 damaged copies still opened`);
    },
    120_000,
  );

  // Random damage to the XML inside a valid ZIP (where the CRC can't catch it): container,
  // package document, nav, NCX and chapters.
  it("damaged XML fails cleanly", async () => {
    const random = new SeededRandom(42);
    const files = syntheticBookFiles();
    let opened = 0;
    for (let round = 0; round < 600; round++) {
      const copy = files.map(([p, t]) => [p, t] as [string, string]);
      const target = random.int(0, copy.length - 1);
      let text = [...copy[target][1]];
      for (let i = random.int(1, 5); i > 0; i--) text = damageText(text, random);
      copy[target][1] = text.join("");
      if (await exercise(await testZip(copy))) opened++;
    }
    console.log(`XML fuzz: ${opened}/600 damaged books still opened`);
  }, 120_000);
});

describe("hostile archives", () => {
  it("cuts off a zip bomb: an entry claiming 1 KB that inflates to 64 MB", async () => {
    const bomb = new Uint8Array(deflateRawSync(new Uint8Array(64 * 1024 * 1024)));
    expect(bomb.length).toBeLessThan(200_000);
    const archive = await ZipArchive.open(rawZip([{ path: "bomb.bin", method: 8, payload: bomb, crc: 0, declaredSize: 1024 }]));
    await expect(archive.read("bomb.bin")).rejects.toBeInstanceOf(EPUBError);
  });

  it("refuses an entry that admits to being huge, before decompressing", async () => {
    const archive = await ZipArchive.open(
      rawZip([{ path: "big.bin", method: 8, payload: new Uint8Array([0x03, 0x00]), crc: 0, declaredSize: 900_000_000 }]),
    );
    await expect(archive.read("big.bin")).rejects.toMatchObject({ kind: "entryTooLarge" });
  });

  it("treats a lying central directory as corrupt", async () => {
    const good = await testZip([
      ["a.txt", "hello"],
      ["b.txt", "world"],
    ]);
    const eocd = good.length - 22;
    // Claim more entries than the directory holds.
    const tooMany = good.slice();
    tooMany[eocd + 8] = 50;
    tooMany[eocd + 10] = 50;
    await expect(ZipArchive.open(tooMany)).rejects.toBeInstanceOf(EPUBError);
    // Point the directory past the end of the file.
    const outOfBounds = good.slice();
    outOfBounds[eocd + 16] = 0xff;
    outOfBounds[eocd + 17] = 0xff;
    await expect(ZipArchive.open(outOfBounds)).rejects.toBeInstanceOf(EPUBError);
    // Point an entry's data past the end of the file.
    const badLocal = good.slice();
    const cdOffset = good[eocd + 16] | (good[eocd + 17] << 8);
    badLocal[cdOffset + 20] = 0xff;
    badLocal[cdOffset + 21] = 0xff;
    badLocal[cdOffset + 22] = 0xff;
    await expect((await ZipArchive.open(badLocal)).read("a.txt")).rejects.toBeInstanceOf(EPUBError);
  });

  it("says empty and tiny files aren't EPUBs", async () => {
    for (const size of [0, 1, 21, 22, 100]) {
      await expect(Book.open(new Uint8Array(size))).rejects.toBeInstanceOf(EPUBError);
    }
  });
});

describe("hostile XML", () => {
  // Ten thousand nested elements: the parser's depth limit turns this into an error.
  it("fails cleanly on deeply nested XML", async () => {
    const depth = 10_000;
    const book = await Book.open(await SyntheticEPUB.withBody("<div>".repeat(depth) + "deep" + "</div>".repeat(depth)));
    await expect(book.bodyText(0)).rejects.toMatchObject({ kind: "invalidXML" });
    expect(await book.search("deep")).toEqual([]);

    const nav =
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc">' +
      '<ol><li><a href="ch1.xhtml">x</a>'.repeat(5_000) +
      "</li></ol>".repeat(5_000) +
      "</nav></body></html>";
    expect((await Book.open(await SyntheticEPUB.simple({ nav }))).toc).toEqual([]); // depth limit: no TOC, still opens
  });

  it("works with nesting just inside the limit", async () => {
    const depth = 200;
    const book = await Book.open(await SyntheticEPUB.withBody("<div>".repeat(depth) + "deep" + "</div>".repeat(depth)));
    expect(await book.search("deep")).toHaveLength(1);
  });

  // "Billion laughs": entities that expand exponentially. DTD declarations are never expanded.
  it("doesn't expand entity bombs", async () => {
    let dtd = '<!ENTITY a0 "ha">';
    for (let i = 1; i <= 30; i++) dtd += `<!ENTITY a${i} "&a${i - 1};&a${i - 1};&a${i - 1};&a${i - 1};">`;
    const book = await Book.open(
      await SyntheticEPUB.withChapter(`<?xml version="1.0"?>
<!DOCTYPE html [${dtd}]>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>&a30;</p></body></html>`),
    );
    const start = Date.now();
    expect(await book.bodyText(0)).toBe("&a30;");
    expect(Date.now() - start).toBeLessThan(1000);
  });

  // External entities and DTDs are never fetched (no file or network access).
  it("never loads external entities", async () => {
    const secret = join(tmpdir(), `epub-secret-${Date.now()}.txt`);
    writeFileSync(secret, "TOP SECRET");
    try {
      const book = await Book.open(
        await SyntheticEPUB.withChapter(`<?xml version="1.0"?>
<!DOCTYPE html [<!ENTITY leak SYSTEM "${pathToFileURL(secret).href}">]>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>x&leak;y</p></body></html>`),
      );
      expect(await book.bodyText(0)).not.toContain("TOP SECRET");
    } finally {
      rmSync(secret, { force: true });
    }
  });
});

describe("hostile queries", () => {
  it("searches for every punctuation character literally, without throwing", async () => {
    const punctuation = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
    const book = await Book.open(await SyntheticEPUB.withBody(`<p>${escapeXML(punctuation)}</p>`));
    for (const c of punctuation) {
      expect(await book.search(c), c).toHaveLength(1);
    }
    expect(await book.search(punctuation)).toHaveLength(1);
  });
});

// MARK: - Damage

function damageBytes(data: Uint8Array<ArrayBuffer>, random: SeededRandom, focusOnStructure: boolean): Uint8Array<ArrayBuffer> {
  if (!data.length) return data;
  // ZIP structure lives in the last few hundred bytes (central directory); data is everything else.
  const low = focusOnStructure ? Math.max(0, data.length - 600) : 0;
  const position = () => random.int(low, data.length - 1);
  switch (random.int(0, 3)) {
    case 0:
    case 1: {
      const copy = data.slice();
      copy[position()] = random.int(0, 255);
      return copy;
    }
    case 2:
      return data.slice(0, random.int(0, data.length - 1));
    default: {
      const start = position();
      const span = data.slice(start, Math.min(data.length, start + random.int(1, 64)));
      const at = position();
      const out = new Uint8Array(data.length + span.length);
      out.set(data.subarray(0, at));
      out.set(span, at);
      out.set(data.subarray(at), at + span.length);
      return out;
    }
  }
}

const HOSTILE_TOKENS = [
  "<", ">", "&", "&nbsp;", "&bogus;", "&#0;", "&#xD800;", "&#x110000;", "]]>", "<![CDATA[",
  "\u0000", "￾", '"', "'", "</p>", "<p>", "</html>", '<?xml version="1.0"?>',
  '<!DOCTYPE x [<!ENTITY e "eee">]>', "&e;", "../../../", "%", "‮", '<itemref idref="nope"/>',
  'href=""', 'src="/etc/passwd"', 'full-path=""',
];

function damageText(text: string[], random: SeededRandom): string[] {
  const position = text.length ? random.int(0, text.length - 1) : 0;
  const out = text.slice();
  switch (random.int(0, 3)) {
    case 0:
      out.splice(position, random.int(1, 40));
      break;
    case 1:
    case 2:
      out.splice(position, 0, ...HOSTILE_TOKENS[random.int(0, HOSTILE_TOKENS.length - 1)]);
      break;
    default: {
      const span = out.slice(position, position + random.int(1, 200));
      out.splice(Math.min(out.length, position + random.int(0, 50)), 0, ...span);
    }
  }
  return out;
}

/** A small but complete EPUB 3 with nav, NCX and two chapters, as editable text files. */
function syntheticBookFiles(): [string, string][] {
  const opf = SyntheticEPUB.opf({
    metadata: '<dc:title>Fuzz</dc:title><dc:creator>A</dc:creator><dc:language>en</dc:language><meta name="cover" content="cover"/>',
    manifest: `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/>
<item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>`,
    spine: `<itemref idref="c1"/><itemref idref="c2" linear="no"/>`,
    spineAttributes: `toc="ncx" page-progression-direction="ltr"`,
  });
  const nav = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>n</title></head><body>
<nav epub:type="toc"><ol><li><a href="text/c1.xhtml#a">One &amp; only</a><ol><li><a href="text/c2.xhtml">Two</a></li></ol></li></ol></nav>
</body></html>`;
  const ncx = `<?xml version="1.0"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>
<navPoint id="p1"><navLabel><text>One</text></navLabel><content src="text/c1.xhtml"/>
<navPoint id="p2"><navLabel><text>Two</text></navLabel><content src="text/c2.xhtml"/></navPoint></navPoint>
</navMap></ncx>`;
  const chapter = (n: number) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c${n}</title><link rel="stylesheet" href="../s.css"/></head>
<body><h1 id="a">Chapter ${n}</h1><p>The quick&nbsp;brown fox &mdash; jumps over <i>the</i> lazy dog.</p>
<p><img src="../cover.jpg" alt="x"/><a href="c${3 - n}.xhtml#a">next</a></p></body></html>`;
  return [
    ["mimetype", "application/epub+zip"],
    ["META-INF/container.xml", SyntheticEPUB.container("OEBPS/content.opf")],
    ["OEBPS/content.opf", opf],
    ["OEBPS/nav.xhtml", nav],
    ["OEBPS/toc.ncx", ncx],
    ["OEBPS/text/c1.xhtml", chapter(1)],
    ["OEBPS/text/c2.xhtml", chapter(2)],
    ["OEBPS/cover.jpg", "ÿØÿnot really a jpeg"],
  ];
}

function escapeXML(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
