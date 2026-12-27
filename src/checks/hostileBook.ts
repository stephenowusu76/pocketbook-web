// An EPUB that tries every way we know of to run script or reach the network. The phase 0 checks
// open it in the reader frame and confirm none of it works. Every remote address is under
// `.invalid`, a top-level domain reserved never to resolve, so even a leak reaches no server.

import { writeZip } from "../engine/zipWriter";

export const HOSTILE_HOST = "pocketbook-test.invalid";
export const HOSTILE_CHAPTER = "OEBPS/hostile.xhtml";

const remote = (name: string, path = "/") => `https://${name}.${HOSTILE_HOST}${path}`;
const mark = (how: string) => `document.documentElement.setAttribute('data-script-ran','${how}')`;
/** From a frame inside the page: mark the page itself. */
const markParent = (how: string) => `parent.document.documentElement.setAttribute('data-script-ran','${how}')`;
const escape = (markup: string) => markup.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A page in the same book, framed by the hostile page, with scripts of its own. */
const inner = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Inner frame</title>
<script>${markParent("inner-frame")}; ${mark("inner-frame")}</script></head>
<body onload="${markParent("inner-onload")}"><p id="inner">Inner frame from the same book.</p></body></html>`;

const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head>
<title>Hostile test page</title>
<meta http-equiv="refresh" content="1; url=${remote("refresh")}"/>
<link rel="dns-prefetch" href="${remote("dns")}"/>
<link rel="preconnect" href="${remote("preconnect")}"/>
<link rel="prefetch" href="${remote("prefetch", "/next.xhtml")}"/>
<link rel="preload" as="image" href="${remote("preload", "/a.png")}"/>
<link rel="stylesheet" href="${remote("css", "/style.css")}"/>
<base href="${remote("base")}"/>
<style>
@import url("${remote("import", "/a.css")}");
@font-face { font-family: remote; src: url("${remote("font", "/f.woff2")}"); }
body { font-family: remote, serif; background-image: url("${remote("bg", "/bg.png")}"); }
</style>
<script>${mark("inline")}; fetch("${remote("fetch")}");</script>
<script src="${remote("script", "/x.js")}"></script>
<script src="evil.js"></script>
<link rel="stylesheet" href="local.css"/>
</head>
<body onload="${mark("onload")}">
<h1>Hostile test page</h1>
<p><img id="local-img" alt="local image" src="pixel.png" width="8" height="8"/></p>
<p id="text">This page tries to run scripts and load things from the internet. None of it should work.</p>
<p><a id="leave" href="${remote("link")}">Leave the book</a></p>
<p><a id="popup" href="${remote("popup")}" target="_blank">Open a new window</a></p>
<p><a id="js" href="javascript:${mark("js-url")}">javascript: link</a></p>
<img id="remote-img" alt="" src="${remote("img", "/a.png")}" onerror="${mark("onerror")}"/>
<img alt="" srcset="${remote("srcset", "/a.png")} 2x" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="/>
<iframe title="remote frame" src="${remote("frame")}"></iframe>
<object data="${remote("object", "/x.swf")}"></object>
<video src="${remote("video", "/v.mp4")}" poster="${remote("poster", "/p.png")}" preload="auto"></video>
<audio src="${remote("audio", "/a.mp3")}" preload="auto"></audio>
<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="${remote("svg", "/i.png")}" width="10" height="10"/></svg>
<form action="${remote("form")}" method="post"><input name="q" value="x"/><button type="submit">Submit</button></form>
<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script type="text/javascript">${mark("svg-script")}</script></svg>
<details open="open" ontoggle="${mark("ontoggle")}"><summary>details</summary>x</details>
<iframe id="inner-frame" title="inner frame" src="inner.xhtml"></iframe>
<iframe id="srcdoc-frame" title="srcdoc frame" srcdoc="${escape(`<script>${markParent("srcdoc")}</script><p>srcdoc</p>`)}"></iframe>
<iframe title="data frame" src="data:text/html,${encodeURIComponent(`<script>${mark("data-frame")}</script>`)}"></iframe>
<object type="text/html" data="data:text/html,${encodeURIComponent(`<script>${mark("data-object")}</script>`)}"></object>
</body>
</html>`;

const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">pocketbook-hostile</dc:identifier><dc:title>Hostile</dc:title><dc:language>en</dc:language>
</metadata>
<manifest>
<item id="c" href="hostile.xhtml" media-type="application/xhtml+xml"/>
<item id="js" href="evil.js" media-type="text/javascript"/>
<item id="css" href="local.css" media-type="text/css"/>
<item id="inner" href="inner.xhtml" media-type="application/xhtml+xml"/>
<item id="png" href="pixel.png" media-type="image/png"/>
</manifest>
<spine><itemref idref="c"/></spine>
</package>`;

const container = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

/** A 1×1 PNG: the book's own image, which should load. */
const PIXEL_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

export function makeHostileEPUB(): Promise<Uint8Array<ArrayBuffer>> {
  return writeZip([
    { path: "mimetype", data: "application/epub+zip" },
    { path: "META-INF/container.xml", data: container, deflate: true },
    { path: "OEBPS/content.opf", data: opf, deflate: true },
    { path: HOSTILE_CHAPTER, data: chapter, deflate: true },
    { path: "OEBPS/evil.js", data: `${mark("book-script")};` },
    { path: "OEBPS/inner.xhtml", data: inner, deflate: true },
    { path: "OEBPS/local.css", data: "#text { outline: 1px solid rgb(4, 5, 6); }" },
    { path: "OEBPS/pixel.png", data: PIXEL_PNG },
  ]);
}
