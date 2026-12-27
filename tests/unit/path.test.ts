// Port of PathTests.swift.

import { describe, expect, it } from "vitest";
import { directoryOf, makeHref, normalizePath, resolveHref } from "../../src/engine/href";

describe("resolveHref", () => {
  it.each([
    ["ch1.xhtml", "OEBPS/content.opf", "OEBPS/ch1.xhtml", undefined],
    ["text/ch1.xhtml#p3", "OEBPS/content.opf", "OEBPS/text/ch1.xhtml", "p3"],
    ["../images/a.png", "OEBPS/text/ch1.xhtml", "OEBPS/images/a.png", undefined],
    ["./ch2.xhtml", "OEBPS/ch1.xhtml", "OEBPS/ch2.xhtml", undefined],
    ["#note1", "OEBPS/ch1.xhtml", "OEBPS/ch1.xhtml", "note1"],
    ["my%20file.xhtml", "OEBPS/content.opf", "OEBPS/my file.xhtml", undefined],
    ["/root.xhtml", "OEBPS/content.opf", "root.xhtml", undefined],
    ["ch1.xhtml?x=1#a", "content.opf", "ch1.xhtml", "a"],
    ["ch1.xhtml#", "content.opf", "ch1.xhtml", undefined],
    ["bad%zzescape.xhtml", "content.opf", "bad%zzescape.xhtml", undefined],
  ])("resolves %s relative to %s", (href, base, path, fragment) => {
    expect(resolveHref(href, base)).toEqual(makeHref(path, fragment));
  });

  it.each([
    "https://example.com/x.html",
    "http://example.com",
    "mailto:someone@example.com",
    "data:image/png;base64,AAAA",
    "javascript:alert(1)",
    "",
    "   ",
    "../../../etc/passwd",
    "/../secret.txt",
  ])("rejects external and escaping href %j", (href) => {
    expect(resolveHref(href, "OEBPS/text/ch1.xhtml")).toBeNull();
  });
});

describe("paths", () => {
  it("normalizes", () => {
    expect(normalizePath("a/./b//c/../d")).toBe("a/b/d");
    expect(normalizePath("a/../../b")).toBeNull();
    expect(directoryOf("OEBPS/text/ch1.xhtml")).toBe("OEBPS/text/");
    expect(directoryOf("content.opf")).toBe("");
  });
});
