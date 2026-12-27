// Phase 0: the risky assumptions the PWA plan rests on, checked in the browser it will run in.
// See PLAN.md §Phase 0 for what each check is for and what to do if one fails.

import { bookFileURL, BOOK_PATH } from "../engine/bookServer";
import { Book } from "../engine/book";
import { flattenTOC } from "../engine/model";
import { loadPDFJS, openPDF, type OpenPDF } from "../pdf/pdfjs";
import { createBookFrame, guardLinks, loadInFrame } from "../reader/frame";
import { readAll } from "../engine/source";
import { CHUNK_SIZE, closeDB, getFile, putFile } from "../storage/db";
import type { Checks } from "./runner";
import { HOSTILE_CHAPTER, makeHostileEPUB } from "./hostileBook";

export interface Inputs {
  epub: Blob;
  epubName: string;
  pdf: Blob;
  pdfName: string;
}

export interface Areas {
  book: HTMLElement;
  hostile: HTMLElement;
  pdf: HTMLElement;
}

const SAMPLE_ID = "phase0-epub";
const HOSTILE_ID = "phase0-hostile";
const PDF_ID = "phase0-pdf";

const ENV = "Environment";
const STORAGE = "Storage";
const EPUB = "EPUB in the book frame";
const HOSTILE = "Hostile book";
const PDF = "PDF.js";
const NETWORK = "Network";

export async function runPhase0(checks: Checks, inputs: Inputs, areas: Areas): Promise<void> {
  checks.clear();
  for (const area of Object.values(areas)) area.replaceChildren();
  try {
    await runAll(checks, inputs, areas);
  } catch (error) {
    checks.set("crash", "Runner", "The checks stopped early", "fail", error instanceof Error ? error.message : String(error));
  } finally {
    checks.finish();
  }
}

async function runAll(checks: Checks, inputs: Inputs, areas: Areas): Promise<void> {
  const scope = await environment(checks);
  await storage(checks, inputs);
  const frames: HTMLIFrameElement[] = [];
  if (scope) {
    const book = await epub(checks, inputs, areas.book, scope);
    if (book) frames.push(book);
    const hostile = await hostileBook(checks, areas.hostile, scope);
    if (hostile) frames.push(hostile);
  } else {
    checks.set("epub-skipped", EPUB, "Skipped", "fail", "No service worker controls this page, so book files can't be served.");
  }
  await pdf(checks, inputs, areas.pdf);
  await network(checks, frames);
}

// MARK: - Environment

async function environment(checks: Checks): Promise<string | null> {
  await checks.run("secure", ENV, "Secure context", () =>
    isSecureContext ? ["pass", location.origin] : ["fail", "Service workers need HTTPS (or localhost)."],
  );

  let scope: string | null = null;
  await checks.run("sw", ENV, "Service worker controls the page", async () => {
    if (!("serviceWorker" in navigator)) return ["fail", "Service workers aren't supported here."];
    const registration = await withTimeout(navigator.serviceWorker.ready, 10_000, "service worker never became ready");
    if (!navigator.serviceWorker.controller) {
      await withTimeout(
        new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true })),
        5_000,
        "the worker is installed but doesn't control this page yet: reload",
      );
    }
    scope = registration.scope;
    const info = await askWorker<{ version: string; precached: number }>({ type: "version" });
    return ["pass", `scope ${registration.scope}, version ${info.version}, ${info.precached} files cached for offline use`];
  });

  await checks.run("standalone", ENV, "Opened as an installed app", () => {
    const standalone =
      matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    return standalone
      ? ["pass", "Running from the Home Screen / as an installed app."]
      : ["info", "Running in a browser tab. On iPhone, Share → Add to Home Screen, then run these checks from there."];
  });

  await checks.run("online", ENV, "Connection", () => [
    "info",
    navigator.onLine ? "Online. Run again in Airplane Mode to check offline use." : "Offline.",
  ]);

  await checks.run("apis", ENV, "Browser features the app needs", () => {
    const missing: string[] = [];
    const probe = (name: string, test: () => unknown) => {
      try {
        if (!test()) missing.push(name);
      } catch {
        missing.push(name);
      }
    };
    probe("DecompressionStream deflate-raw", () => new DecompressionStream("deflate-raw"));
    probe("CompressionStream deflate-raw", () => new CompressionStream("deflate-raw"));
    probe("crypto.subtle", () => crypto.subtle);
    probe("IndexedDB", () => indexedDB);
    probe("CSS Custom Highlight API", () => CSS.highlights && typeof Highlight === "function");
    probe("module Workers", () => typeof Worker === "function");
    return missing.length ? ["fail", `Missing: ${missing.join(", ")}`] : ["pass", "All present."];
  });

  await checks.run("persist", ENV, "Persistent storage", async () => {
    if (!navigator.storage?.persist) return ["warn", "navigator.storage.persist isn't available."];
    const already = await navigator.storage.persisted();
    const granted = already || (await navigator.storage.persist());
    const estimate = await navigator.storage.estimate?.();
    const quota = estimate?.quota ? `quota ${mb(estimate.quota)}, used ${mb(estimate.usage ?? 0)}` : "no estimate";
    return granted
      ? ["pass", `Granted: the browser won't clear this app's data to free space. ${quota}.`]
      : ["warn", `Not granted (normal in a browser tab; installed apps usually get it). ${quota}.`];
  });

  return scope;
}

// MARK: - Storage

async function storage(checks: Checks, inputs: Inputs): Promise<void> {
  await checks.run("idb", STORAGE, "Book file kept in IndexedDB (1 MB chunks)", async () => {
    await putFile(SAMPLE_ID, inputs.epub);
    await closeDB(); // read it back over a fresh connection, not from memory
    const stored = await getFile(SAMPLE_ID);
    if (!stored) return ["fail", "Nothing read back."];
    if (stored.size !== inputs.epub.size) return ["fail", `Size changed: ${inputs.epub.size} → ${stored.size}.`];
    const [a, b] = await Promise.all([sha256(new Uint8Array(await inputs.epub.arrayBuffer())), sha256(await readAll(stored))]);
    if (a !== b) return ["fail", "Contents changed."];
    // A range that straddles a chunk boundary, when the file is big enough to have one.
    if (stored.size > CHUNK_SIZE + 10) {
      const across = await stored.read(CHUNK_SIZE - 10, CHUNK_SIZE + 10);
      const expected = new Uint8Array(await inputs.epub.slice(CHUNK_SIZE - 10, CHUNK_SIZE + 10).arrayBuffer());
      if (across.join() !== expected.join()) return ["fail", "A read across chunks came back wrong."];
    }
    return ["pass", `${inputs.epubName}, ${kb(stored.size)}, ${Math.ceil(stored.size / CHUNK_SIZE)} chunk(s), SHA-256 ${a.slice(0, 12)}… matches.`];
  });
}

// MARK: - EPUB

async function epub(checks: Checks, inputs: Inputs, area: HTMLElement, scope: string): Promise<HTMLIFrameElement | null> {
  type Chapter = { path: string; textLength: number; spineIndex: number; text: string };
  let chapter: Chapter | null = null;

  let book: Book | null = null;
  await checks.run("parse", EPUB, "Open the book and find a chapter (engine)", async () => {
    const started = performance.now();
    book = await Book.open(inputs.epub);
    const opened = performance.now() - started;
    // A real chapter is a better test than the table of contents or a non-linear page.
    for (const [index, item] of book.spine.entries()) {
      if (index >= 20) break;
      if (!item.isLinear || book.manifestItem(item.path)?.properties.has("nav")) continue;
      const text = await book.bodyText(index).catch(() => "");
      if (text.trim().length > 1500) {
        chapter = { path: item.path, textLength: text.trim().length, spineIndex: index, text };
        break;
      }
    }
    const { title, authors } = book.metadata;
    const about = `"${title}" by ${authors.join(", ") || "unknown"}: ${book.spine.length} in the spine, ${flattenTOC(book.toc).length} TOC entries, cover ${book.coverPath ? "yes" : "no"}; opened in ${Math.round(opened)} ms`;
    if (!chapter) return ["fail", `${about}. No chapter with text in the first 20 spine items.`];
    return ["pass", `${about}; using ${(chapter as { path: string }).path}.`];
  });
  if (!chapter || !book) return null;
  const { path, textLength, spineIndex, text: engineText } = chapter as Chapter;
  const opened = book as Book;
  const url = bookFileURL(scope, SAMPLE_ID, path);
  const bookBase = new URL(`${BOOK_PATH}${SAMPLE_ID}/`, scope).href;

  await checks.run("serve", EPUB, "Service worker serves the chapter with a CSP", async () => {
    const response = await fetch(url);
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    if (!response.ok) return ["fail", `HTTP ${response.status}`];
    if (!csp.includes("script-src 'none'")) return ["fail", `CSP missing or wrong: "${csp}"`];
    return ["pass", `${response.headers.get("Content-Type")}, ${kb(Number(response.headers.get("Content-Length")))}, CSP: ${csp.split(";")[0]}; …`];
  });

  const frame = createBookFrame("Sample book page");
  area.append(frame);
  let doc: Document | null = null;

  await checks.run("frame", EPUB, "Chapter shows in the frame, scripts off", async () => {
    doc = await loadInFrame(frame, url);
    if (doc.querySelector("#run")) return ["fail", "The frame got the app's own page: its load bypassed the service worker."];
    const shown = (doc.body?.textContent ?? "").trim().length;
    if (shown < textLength * 0.9) return ["fail", `Only ${shown} of ${textLength} characters of text arrived.`];
    const images = [...doc.images];
    await Promise.all(images.map((img) => img.decode().catch(() => {})));
    const broken = images.filter((img) => img.naturalWidth === 0);
    if (broken.length) return ["fail", `${broken.length} of ${images.length} images didn't load: ${broken[0].getAttribute("src")}`];
    return ["pass", `${doc.contentType}, ${shown} characters, ${images.length} images, ${doc.styleSheets.length} stylesheets.`];
  });
  if (!doc) return frame;
  const page = doc as Document;
  const win = frame.contentWindow as (Window & typeof globalThis) | null;
  if (!win) return frame;

  // Search offsets point into the engine's body text; the reader finds them in the page's
  // document.body.textContent. They must be the same text.
  await checks.run("text-parity", EPUB, "The engine's text matches the browser's", () => {
    const shown = page.body?.textContent ?? "";
    if (shown === engineText) return ["pass", `Identical: ${shown.length} UTF-16 code units.`];
    let at = 0;
    while (at < shown.length && shown[at] === engineText[at]) at++;
    const near = (t: string) => JSON.stringify(t.slice(Math.max(0, at - 20), at + 20));
    return ["fail", `They differ at ${at} (engine ${engineText.length}, browser ${shown.length}): engine ${near(engineText)}, browser ${near(shown)}.`];
  });

  await checks.run("search", EPUB, "Search the whole book (engine)", async () => {
    // A word from the chapter, so there's at least one match.
    const word = engineText.split(/\s+/).find((w) => /^[\p{L}]{5,}$/u.test(w)) ?? "the";
    const started = performance.now();
    const results = await opened.search(word, 500);
    const took = Math.round(performance.now() - started);
    const inChapter = results.filter((r) => r.spineIndex === spineIndex);
    if (!inChapter.length) return ["fail", `"${word}" wasn't found in the chapter it came from.`];
    const first = inChapter[0];
    const found = engineText.slice(first.offset, first.offset + first.length);
    if (found.toLowerCase() !== word.toLowerCase()) return ["fail", `The offset points at "${found}", not "${word}".`];
    return ["pass", `"${word}": ${results.length} match(es) across ${opened.spine.length} sections in ${took} ms; e.g. "${first.before}${first.match}${first.after}".`];
  });

  await checks.run("style", EPUB, "App can style the page (reader CSS)", () => {
    const style = page.createElement("style");
    style.textContent = `html { background: rgb(250, 247, 240) !important; } body { outline: 0 solid rgb(1, 2, 3); }
::highlight(pb-highlight) { background-color: rgb(255, 214, 0); color: rgb(0, 0, 0); }
::highlight(pb-selection) { background-color: rgb(120, 200, 255); color: rgb(0, 0, 0); }`;
    (page.head ?? page.documentElement).append(style);
    const outline = win.getComputedStyle(page.body).outlineColor;
    return outline === "rgb(1, 2, 3)" ? ["pass", "An injected <style> applies inside the book's CSP."] : ["fail", `Computed outline ${outline}`];
  });

  await checks.run("highlight", EPUB, "Highlight text in the frame from the app (Custom Highlight API)", () => {
    const node = firstTextNode(page, 40);
    if (!node) return ["fail", "No text node to highlight."];
    const text = node.data;
    const start = text.search(/\S/);
    const range = page.createRange();
    range.setStart(node, start);
    range.setEnd(node, Math.min(text.length, start + 30));
    const rects = range.getClientRects().length;

    // Prefer the frame's own Highlight class; fall back to the app's.
    const frameHighlight = (win as unknown as { Highlight?: typeof Highlight }).Highlight;
    const registry = win.CSS?.highlights;
    if (!registry) return ["fail", "The frame has no CSS.highlights registry."];
    let realm = "frame";
    let highlight: Highlight;
    try {
      highlight = new (frameHighlight ?? Highlight)(range);
      if (!frameHighlight) realm = "app (frame has no Highlight)";
    } catch {
      highlight = new Highlight(range);
      realm = "app";
    }
    registry.set("pb-highlight", highlight);
    if (!registry.has("pb-highlight")) return ["fail", "Registered, but the registry doesn't have it."];
    return ["pass", `"${range.toString()}" highlighted (yellow) using the ${realm}'s Highlight; ${rects} line box(es) measured.`];
  });

  checks.set("select", EPUB, "Select text in the frame (try it)", "waiting", "Select a few words in the sample page above.");
  const onSelection = (how: string) => {
    const selection = win.getSelection();
    const text = selection?.toString().trim() ?? "";
    if (!selection || text.length < 3 || selection.rangeCount === 0) return false;
    const FrameHighlight = (win as unknown as { Highlight?: typeof Highlight }).Highlight ?? Highlight;
    win.CSS.highlights.set("pb-selection", new FrameHighlight(selection.getRangeAt(0).cloneRange()));
    checks.update("select", "pass", `Read "${text.slice(0, 40)}" from the app (${how}) and marked it blue.`);
    return true;
  };
  page.addEventListener("selectionchange", () => onSelection("selectionchange event"));
  const poll = setInterval(() => {
    if (checks.results.get("select")?.status !== "waiting") clearInterval(poll);
    else onSelection("polling — selectionchange didn't reach the app");
  }, 700);

  frame.dataset.bookBase = bookBase;
  return frame;
}

// MARK: - Hostile book

async function hostileBook(checks: Checks, area: HTMLElement, scope: string): Promise<HTMLIFrameElement | null> {
  const url = bookFileURL(scope, HOSTILE_ID, HOSTILE_CHAPTER);
  const bookBase = new URL(`${BOOK_PATH}${HOSTILE_ID}/`, scope).href;
  const frame = createBookFrame("Hostile test page");
  frame.dataset.bookBase = bookBase;
  area.append(frame);
  let doc: Document | null = null;

  await checks.run("hostile-load", HOSTILE, "Opens", async () => {
    await putFile(HOSTILE_ID, new Blob([await makeHostileEPUB()]));
    await askWorker({ type: "forget", id: HOSTILE_ID }, false);
    doc = await loadInFrame(frame, url);
    if (doc.querySelector("#run")) return ["fail", "The frame got the app's own page: its load bypassed the service worker."];
    // Its meta refresh would fire after 1 s; give it 2.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return ["pass", "Loaded; waited 2 s for anything delayed."];
  });
  if (!doc) return frame;
  const page = doc as Document;

  await checks.run("hostile-script", HOSTILE, "None of the book's JavaScript ran", async () => {
    // The book's own inner page should be there, so its scripts were really given the chance.
    const inner = page.getElementById("inner-frame") as HTMLIFrameElement | null;
    const innerLoaded = await poll(() => inner?.contentDocument?.getElementById("inner") != null, 3000);
    const ran: string[] = [];
    const visit = (doc: Document, where: string) => {
      const marker = doc.documentElement?.getAttribute("data-script-ran");
      if (marker) ran.push(`${marker} (${where})`);
      for (const child of doc.querySelectorAll("iframe")) {
        try {
          if (child.contentDocument) visit(child.contentDocument, child.title || child.id || "frame");
        } catch {
          /* cross-origin: blocked by frame-src, or an opaque data: frame */
        }
      }
    };
    visit(page, "page");
    if (ran.length) return ["fail", `Book script ran: ${ran.join(", ")}.`];
    if (!innerLoaded) return ["warn", "No script ran, but the book's inner frame didn't load, so its scripts weren't tested."];
    return ["pass", "None ran: inline, external, book file, SVG, onload, onerror, ontoggle, srcdoc frame, data: frame and object, and the book's own framed page."];
  });

  await checks.run("hostile-own", HOSTILE, "Its own image and stylesheet load (through the worker)", async () => {
    const img = page.getElementById("local-img") as HTMLImageElement | null;
    await img?.decode().catch(() => {});
    const outline = frame.contentWindow!.getComputedStyle(page.getElementById("text")!).outlineColor;
    const controlled = frame.contentWindow!.navigator.serviceWorker?.controller != null;
    if (!img || img.naturalWidth === 0) return ["fail", `The book's own image didn't load (frame controlled by the worker: ${controlled}).`];
    if (outline !== "rgb(4, 5, 6)") return ["fail", `The book's own stylesheet didn't apply (outline ${outline}).`];
    return ["pass", `Image and stylesheet served from the book; frame controlled by the worker: ${controlled}.`];
  });

  await checks.run("hostile-stayed", HOSTILE, "Frame stayed on the book (meta refresh removed)", () => {
    let href: string;
    try {
      href = frame.contentWindow?.location.href ?? "";
    } catch {
      return ["fail", "The frame navigated away to another origin."];
    }
    if (href !== url) return ["fail", `The frame is now at ${href}`];
    const leftover = page.querySelectorAll('meta[http-equiv="refresh" i], link[rel~="dns-prefetch"], link[rel~="preconnect"], link[rel~="prefetch"], link[rel~="preload"]');
    return leftover.length ? ["warn", `Stayed, but ${leftover.length} network-hint tag(s) survived.`] : ["pass", "Still on the book; refresh and hint tags were stripped."];
  });

  // Do events in the book page reach listeners the app adds? The reader's link catching and
  // selection depend on it. A book-local image (allowed) is added; its `load` listener should fire.
  // Loading is checked by polling, so the answer doesn't depend on the thing being tested.
  await checks.run("hostile-events", HOSTILE, "Events in the book page reach the app", async () => {
    const img = page.createElementNS(XHTML, "img") as HTMLImageElement;
    let heard = false;
    img.addEventListener("load", () => (heard = true));
    img.setAttribute("src", "pixel.png?events");
    img.setAttribute("alt", "");
    page.body.append(img);
    const loaded = await poll(() => img.complete && img.naturalWidth > 0, 3000);
    await poll(() => heard, 500);
    img.remove();
    if (!loaded) return ["fail", "The book's own image didn't load, so this couldn't be tested."];
    return heard
      ? ["pass", "A load event in the book page reached the app's listener."]
      : ["fail", "The image loaded but the app's listener never heard it: events from the book page don't reach the app."];
  });

  // Resource timing can't tell a load the CSP blocked from one that went out, and violation events
  // may not be delivered (iPhone Safari delivered none in the first on-device run). So the policy
  // is tested by its effect, with nothing touching the network: files from the app's own site that
  // sit outside this book's folder must not load into the page. The Playwright test separately
  // confirms nothing reaches the network.
  await checks.run("hostile-csp", HOSTILE, "The book's CSP confines it to its own files", async () => {
    const events: string[] = [];
    const onViolation = (event: SecurityPolicyViolationEvent) => events.push(event.effectiveDirective);
    page.addEventListener("securitypolicyviolation", onViolation);
    const add = <T extends Element>(tag: string, attributes: Record<string, string>) => {
      const element = page.createElementNS(XHTML, tag) as unknown as T;
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
      page.body.append(element);
      return element;
    };
    const appFile = (path: string) => new URL(path, scope).href;
    const appCSS = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')][0]?.href;

    const img = add<HTMLImageElement>("img", { src: appFile("icons/icon-192.png"), alt: "" });
    const probeBox = add<HTMLElement>("div", { class: "check" });
    if (appCSS) add("link", { rel: "stylesheet", href: appCSS });
    const child = add<HTMLIFrameElement>("iframe", { src: appFile("index.html"), title: "probe" });

    const imgLoaded = () => img.complete && img.naturalWidth > 0;
    // The app's stylesheet makes .check a flex box.
    const cssApplied = () => frame.contentWindow!.getComputedStyle(probeBox).display === "flex";
    const frameLoaded = () => {
      try {
        return child.contentDocument?.querySelector("#run") != null;
      } catch {
        return false;
      }
    };
    await new Promise((resolve) => setTimeout(resolve, 2500));
    page.removeEventListener("securitypolicyviolation", onViolation);

    const leaked = [imgLoaded() && "image (img-src)", cssApplied() && "stylesheet (style-src)", frameLoaded() && "page in a frame (frame-src)"].filter(Boolean);
    const remoteImg = page.getElementById("remote-img") as HTMLImageElement | null;
    if (remoteImg && remoteImg.naturalWidth > 0) return ["fail", "The book's remote image loaded."];
    if (!appCSS) return ["warn", "Couldn't find the app's stylesheet to probe with."];
    if (leaked.length) return ["fail", `The CSP let in files from outside the book: ${leaked.join(", ")}.`];
    return [
      "pass",
      `An image, a stylesheet and a page from outside the book's folder were all kept out. CSP violation events delivered: ${events.length ? [...new Set(events)].join(", ") : "none"}.`,
    ];
  });

  checks.set("hostile-link", HOSTILE, "Tap “Leave the book” in the test page (try it)", "waiting", "The app should catch the tap and stay put.");
  // If the tap isn't caught, the frame navigates away: notice that rather than wait forever.
  const watch = setInterval(() => {
    if (checks.results.get("hostile-link")?.status !== "waiting") return clearInterval(watch);
    let left = false;
    try {
      left = frame.contentWindow?.location.href !== url;
    } catch {
      left = true;
    }
    if (left) {
      clearInterval(watch);
      checks.update("hostile-link", "fail", "The frame left the book: the app's click listener didn't catch the tap.");
    }
  }, 500);
  guardLinks(page, bookBase, (href) => {
    let stayed = false;
    try {
      stayed = frame.contentWindow?.location.href === url;
    } catch {
      /* navigated away */
    }
    checks.update("hostile-link", stayed ? "pass" : "fail", stayed ? `Caught the tap on ${href}; the frame stayed on the book.` : "The frame left the book.");
  });
  return frame;
}

// MARK: - PDF

async function pdf(checks: Checks, inputs: Inputs, area: HTMLElement): Promise<void> {
  const sample = inputs.pdfName === "sample.pdf";
  let opened: OpenPDF | null = null;

  await checks.run("pdf-open", PDF, "Opens with the bundled worker and data files", async () => {
    await putFile(PDF_ID, inputs.pdf);
    const stored = await getFile(PDF_ID);
    if (!stored) return ["fail", "The PDF wasn't stored."];
    opened = await openPDF(stored); // read by range from the stored chunks
    return ["pass", `${inputs.pdfName}: ${opened.document.numPages} page(s).`];
  });
  if (!opened) return;
  const pdfFile = opened as OpenPDF;
  const page = await pdfFile.document.getPage(1);

  await checks.run("pdf-render", PDF, "Renders page 1", async () => {
    const viewport = page.getViewport({ scale: Math.min(2, devicePixelRatio || 1) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / Math.min(2, devicePixelRatio || 1))}px`;
    area.append(canvas);
    await page.render({ canvas, viewport }).promise;
    const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    let inked = 0;
    let red = 0;
    for (let i = 0; i < pixels.length; i += 16) {
      if (pixels[i] < 200 || pixels[i + 1] < 200 || pixels[i + 2] < 200) inked++;
      if (pixels[i] > 180 && pixels[i + 1] < 120 && pixels[i + 2] < 100) red++;
    }
    if (inked === 0) return ["fail", "The page came out blank."];
    if (sample && red === 0) return ["fail", "The sample's red block is missing."];
    return ["pass", `${canvas.width}×${canvas.height} px, drawn.`];
  });

  await checks.run("pdf-text", PDF, "Text layer (for search and highlights)", async () => {
    const pdfjs = await loadPDFJS();
    const content = await page.getTextContent();
    const text = content.items.map((item) => ("str" in item ? item.str : "")).join(" ");
    if (sample && !text.includes("PocketBook sample PDF")) return ["fail", `Unexpected text: "${text.slice(0, 80)}"`];
    const viewport = page.getViewport({ scale: 1 });
    const layer = document.createElement("div");
    layer.className = "textLayer";
    layer.style.setProperty("--scale-factor", "1");
    area.append(layer);
    await new pdfjs.TextLayer({ textContentSource: content, container: layer, viewport }).render();
    const spans = layer.querySelectorAll("span").length;
    if (text.trim().length === 0) return ["warn", "No text on page 1 (a scanned page?)."];
    return ["pass", `"${text.slice(0, 50)}…", ${spans} text spans laid out.`];
  });

  await checks.run("pdf-links", PDF, "Web links are found (so the reader can catch them)", async () => {
    const links = (await page.getAnnotations()).filter((a: { subtype?: string; url?: string }) => a.subtype === "Link" && a.url);
    if (sample && links.length === 0) return ["fail", "The sample's link wasn't found."];
    return ["pass", links.length ? `${links.length}: ${links.map((l: { url?: string }) => l.url).join(", ")}. Nothing was opened.` : "No web links on page 1."];
  });
  await pdfFile.close();
}

// MARK: - Network

async function network(checks: Checks, frames: HTMLIFrameElement[]): Promise<void> {
  await checks.run("network", NETWORK, "The app and the sample book loaded only their own files", () => {
    // The hostile page is left out: its blocked attempts are listed by resource timing too, and
    // the CSP check above covers it.
    const names = performance.getEntriesByType("resource").map((e) => e.name);
    for (const frame of frames.filter((f) => f.title !== "Hostile test page")) {
      try {
        names.push(...frame.contentWindow!.performance.getEntriesByType("resource").map((e) => e.name));
      } catch {
        names.push(`(frame ${frame.title} unreachable)`);
      }
    }
    const outside = names.filter((name) => !name.startsWith(location.origin) && !/^(data|blob):/.test(name));
    if (outside.length) return ["fail", `Outside requests: ${[...new Set(outside)].join(", ")}`];
    return [
      "pass",
      `${names.length} loads, all from ${location.origin}. (PDF.js's worker loads its data files itself; the Playwright test watches those too.)`,
    ];
  });
}

// MARK: - Helpers

const XHTML = "http://www.w3.org/1999/xhtml";

/** Resolves true as soon as `test` passes, or false after `ms`. */
async function poll(test: () => boolean, ms: number): Promise<boolean> {
  for (let waited = 0; waited <= ms; waited += 100) {
    if (test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return test();
}

function firstTextNode(doc: Document, minLength: number): Text | null {
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node as Text).data.trim().length >= minLength) return node as Text;
  }
  return null;
}

async function askWorker<T>(message: object, expectReply = true): Promise<T> {
  const worker = navigator.serviceWorker.controller;
  if (!worker) throw new Error("no controlling service worker");
  if (!expectReply) {
    worker.postMessage(message);
    return undefined as T;
  }
  const channel = new MessageChannel();
  const reply = new Promise<T>((resolve) => (channel.port1.onmessage = (event) => resolve(event.data as T)));
  worker.postMessage(message, [channel.port2]);
  return withTimeout(reply, 3000, "the service worker didn't answer");
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), ms))]);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

