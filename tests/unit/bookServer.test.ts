import { describe, expect, it } from "vitest";
import { BookServer, bookFileURL } from "../../src/engine/bookServer";
import { sanitizeMarkup } from "../../src/engine/sanitize";
import { bytesSource } from "../../src/engine/source";
import { writeZip } from "../../src/engine/zipWriter";

const scope = "https://reader.example/app/";

async function server(files: Record<string, string>) {
  const zip = await writeZip(Object.entries(files).map(([path, data]) => ({ path, data, deflate: true })));
  const books = new Map([["b1", bytesSource(zip)]]);
  return new BookServer(scope, async (id) => books.get(id));
}

describe("BookServer", () => {
  it("serves an archive file with its type and a CSP limited to the book", async () => {
    const s = await server({ "OEBPS/ch 1.xhtml": "<html><body>Hi</body></html>" });
    const url = new URL(bookFileURL(scope, "b1", "OEBPS/ch 1.xhtml"));
    expect(url.href).toBe("https://reader.example/app/book/b1/OEBPS/ch%201.xhtml");
    expect(s.matches(url)).toBe(true);

    const response = await s.respond(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/xhtml+xml");
    const csp = response.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("default-src https://reader.example/app/book/b1/ data:");
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("sandbox allow-same-origin allow-scripts");
    expect(csp).not.toMatch(/allow-(popups|forms|top-navigation|modals|downloads)/);
    expect(response.headers.get("X-DNS-Prefetch-Control")).toBe("off");
    expect(await response.text()).toContain("Hi");
  });

  it("ignores URLs outside book/", async () => {
    const s = await server({});
    expect(s.matches(new URL("https://reader.example/app/index.html"))).toBe(false);
    expect(s.matches(new URL("https://reader.example/other/book/b1/x"))).toBe(false);
  });

  it("404s missing files and unknown books, still with the CSP", async () => {
    const s = await server({ "a.xhtml": "<p/>" });
    const missing = await s.respond(new URL(bookFileURL(scope, "b1", "nope.xhtml")));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Content-Security-Policy")).toContain("script-src 'none'");
    expect((await s.respond(new URL(bookFileURL(scope, "zzz", "a.xhtml")))).status).toBe(404);
  });

  it("can't be walked out of the book with ../", async () => {
    const s = await server({ "a.xhtml": "<p/>" });
    // URL parsing resolves dot segments before the request reaches the worker.
    const url = new URL("https://reader.example/app/book/b1/../b2/a.xhtml");
    expect(url.pathname).toBe("/app/book/b2/a.xhtml");
    expect((await s.respond(url)).status).toBe(404);
  });

  it("serves an unreadable chapter as an explanatory page", async () => {
    const zip = await writeZip([{ path: "c.xhtml", data: "<p>chapter text</p>" }]);
    zip[30 + "c.xhtml".length] ^= 0xff; // corrupt it: the CRC check fails
    const s = new BookServer(scope, async () => bytesSource(zip));
    const response = await s.respond(new URL(bookFileURL(scope, "b1", "c.xhtml")));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("can’t be shown");
  });
});

describe("sanitizeMarkup", () => {
  const run = (html: string) => {
    const result = sanitizeMarkup(new TextEncoder().encode(html));
    return { text: new TextDecoder().decode(result.bytes), removed: result.removed, charset: result.charset };
  };

  it("removes meta refresh and network hints, keeps everything else", () => {
    const { text, removed, charset } = run(`<head>
<meta charset="utf-8"/>
<meta http-equiv="Refresh" content="0; url=https://x.invalid/"/>
<meta http-equiv=refresh content="1">
<link rel="stylesheet" href="style.css"/>
<link rel="DNS-Prefetch" href="//x.invalid"/>
<link href="https://x.invalid" rel='preconnect'>
<link rel="alternate prefetch" href="https://x.invalid/n"/>
<link rel="preload" as="image" href="https://x.invalid/a.png"/>
</head>`);
    expect(removed).toBe(6);
    expect(charset).toBe("utf-8");
    expect(text).toContain('<meta charset="utf-8"/>');
    expect(text).toContain('<link rel="stylesheet" href="style.css"/>');
    expect(text).not.toMatch(/refresh|prefetch|preconnect|preload/i);
  });

  it("handles > inside quoted attributes", () => {
    const { text, removed } = run(`<meta content="a > b" http-equiv="refresh"/><p>ok</p>`);
    expect(removed).toBe(1);
    expect(text).toBe("<p>ok</p>");
  });

  it("returns untouched bytes when nothing needs removing", () => {
    const bytes = new TextEncoder().encode(`<html><head><link rel="stylesheet" href="a.css"/></head></html>`);
    const result = sanitizeMarkup(bytes);
    expect(result.bytes).toBe(bytes);
    expect(result.charset).toBeUndefined();
  });

  it("honours a declared non-UTF-8 encoding and re-encodes as UTF-8", () => {
    const latin1 = Uint8Array.from(
      `<?xml version="1.0" encoding="ISO-8859-1"?><meta http-equiv="refresh" content="0"/><p>caf\xe9</p>`,
      (c) => c.charCodeAt(0),
    );
    const result = sanitizeMarkup(latin1);
    expect(result.charset).toBe("utf-8");
    expect(new TextDecoder().decode(result.bytes)).toContain("<p>café</p>");
  });
});
