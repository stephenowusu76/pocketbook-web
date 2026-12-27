// Port of XMLTreeTests.swift, plus the parser's own edge cases.

import { describe, expect, it } from "vitest";
import { EPUBError } from "../../src/engine/errors";
import { parseXML, parseXMLBytes } from "../../src/engine/xml";

const parse = (xml: string) => parseXML(xml, "test.xml");

describe("XML parser (ported from XMLTreeTests)", () => {
  it("keeps HTML entities with an XHTML doctype", () => {
    const root = parse(`<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<p>a&nbsp;b &mdash; c&hellip; &amp; &lt;d&gt;</p>`);
    expect(root.textContent).toBe("a b — c… & <d>");
  });

  it("keeps HTML entities without a doctype", () => {
    expect(parse("<p>x&rsquo;s&nbsp;y</p>").textContent).toBe("x’s y");
  });

  it("keeps unknown entities as literal text", () => {
    expect(parse("<p>a &madeup; b</p>").textContent).toBe("a &madeup; b");
  });

  it("matches names and attributes ignoring prefixes", () => {
    const root = parse(`<opf:package xmlns:opf="http://www.idpf.org/2007/opf" xmlns:epub="http://www.idpf.org/2007/ops">
  <opf:item epub:type="toc" id="x">t<b>ex</b>t</opf:item>
</opf:package>`);
    expect(root.name).toBe("package");
    const item = root.first("item")!;
    expect(item.attr("type")).toBe("toc");
    expect(item.attr("id")).toBe("x");
    expect(item.collapsedText).toBe("text");
    // Namespace declarations aren't attributes.
    expect(root.attributes).toEqual([]);
  });

  it("throws on invalid XML", () => {
    expect(() => parse("<a><b></a>")).toThrow(EPUBError);
  });
});

describe("XML parser", () => {
  const fails = (xml: string) => {
    try {
      parse(xml);
    } catch (error) {
      expect(error).toBeInstanceOf(EPUBError);
      expect((error as EPUBError).kind).toBe("invalidXML");
      return true;
    }
    return false;
  };

  it("is strict about structure, like a browser's XHTML parser", () => {
    for (const bad of [
      "<a>",
      "</a>",
      "<a></b>",
      "<a/><b/>",
      "text<a/>",
      "<a/>text",
      "<a x=1/>",
      "<a x/>",
      '<a x="1" x="2"/>',
      '<a x="<"/>',
      "<a>AT&T</a>",
      "<a>&#0;</a>",
      "<a>&#xD800;</a>",
      "<a>&#x110000;</a>",
      "<a><!-- unterminated</a>",
      "<a><![CDATA[ unterminated</a>",
      "<1a/>",
      "",
      "   ",
    ]) {
      expect(fails(bad), bad).toBe(true);
    }
  });

  it("reads comments, processing instructions, CDATA, character references and line endings", () => {
    const root = parse(`<?xml version="1.0"?>\r\n<!-- c --><a><?pi x?>one<!-- two -->&#x41;&#66;<![CDATA[<raw> & ]]>\r\nend</a>\n<!-- after -->`);
    expect(root.textContent).toBe("oneAB<raw> & \nend");
  });

  it("normalises whitespace in attribute values and decodes their entities", () => {
    expect(parse('<a t="x\ty&amp;z&nbsp;"/>').attr("t")).toBe("x y&z ");
    expect(parse("<a t='single \"quoted\"'/>").attr("t")).toBe('single "quoted"');
  });

  it("matches end tags by their full name", () => {
    expect(parse("<opf:a xmlns:opf='x'><opf:b/></opf:a>").first("b")).toBeDefined();
    expect(fails("<opf:a xmlns:opf='x'></a>")).toBe(true);
  });

  it("ignores declarations in an internal DTD subset, including quoted brackets", () => {
    const root = parse(`<!DOCTYPE a [<!ENTITY e "eee"><!ENTITY f "]>">]><a>&e;</a>`);
    expect(root.textContent).toBe("&e;");
  });

  it("decodes by BOM and encoding declaration", () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...[..."<a>é</a>"].flatMap((c) => [c.charCodeAt(0), 0])]);
    expect(parseXMLBytes(utf16, "x").textContent).toBe("é");
    const latin1 = Uint8Array.from(`<?xml version="1.0" encoding="ISO-8859-1"?><a>caf\xe9</a>`, (c) => c.charCodeAt(0));
    expect(parseXMLBytes(latin1, "x").textContent).toBe("café");
    expect(() => parseXMLBytes(new TextEncoder().encode(`<?xml version="1.0" encoding="nonsense"?><a/>`), "x")).toThrow(EPUBError);
  });

  it("limits nesting depth instead of overflowing", () => {
    const deep = (n: number) => "<d>".repeat(n) + "x" + "</d>".repeat(n);
    expect(parse(deep(256)).textContent).toBe("x");
    expect(fails(deep(257))).toBe(true);
    expect(fails(deep(10_000))).toBe(true);
  });

  it("names the file in its errors", () => {
    expect(() => parseXML("<a>", "OEBPS/ch1.xhtml")).toThrow(/OEBPS\/ch1\.xhtml/);
  });
});
