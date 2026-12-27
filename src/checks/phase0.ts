// Phase 0: the risky assumptions the PWA plan rests on, checked in the browser it will run in.
// See PLAN.md §Phase 0 for what each check is for and what to do if one fails.

import { bookFileURL, BOOK_PATH } from "../engine/bookServer";
import { ZipArchive } from "../engine/zip";
import { loadPDFJS, openPDF, type OpenPDF } from "../pdf/pdfjs";
import { createBookFrame, guardLinks, loadInFrame } from "../reader/frame";
import { readAll } from "../engine/source";
import { CHUNK_SIZE, closeDB, getFile, putFile } from "../storage/db";
import type { Checks } from "./runner";
import { HOSTILE_CHAPTER, HOSTILE_HOST, makeHostileEPUB } from "./hostileBook";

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
const EPUB = "EPUB in the sandboxed frame";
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
    probe("DOMParser", () => new DOMParser());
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
  let chapter: { path: string; textLength: number } | null = null;

  await checks.run("parse", EPUB, "Find a chapter (ZIP reader + DOMParser)", async () => {
    const archive = await ZipArchive.open(inputs.epub);
    const opfPath = findRootfile(await archive.readText("META-INF/container.xml"));
    const opf = parseXML(await archive.readText(opfPath));
    const manifest = new Map<string, string>();
    for (const item of opf.getElementsByTagNameNS("*", "item")) {
      manifest.set(item.getAttribute("id") ?? "", resolvePath(opfPath, item.getAttribute("href") ?? ""));
    }
    const spine = [...opf.getElementsByTagNameNS("*", "itemref")].map((ref) => manifest.get(ref.getAttribute("idref") ?? ""));
    for (const path of spine.slice(0, 20)) {
      if (!path || !archive.has(path)) continue;
      const doc = parseXML(await archive.readText(path), "application/xhtml+xml");
      const textLength = (doc.body?.textContent ?? doc.documentElement.textContent ?? "").trim().length;
      if (textLength > 1500) {
        chapter = { path, textLength };
        break;
      }
    }
    if (!chapter) return ["fail", "No chapter with text in the first 20 spine items."];
    return ["pass", `${archive.entries.length} files, ${spine.length} in the spine; using ${chapter.path}.`];
  });
  if (!chapter) return null;
  const { path, textLength } = chapter as { path: string; textLength: number };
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

  await checks.run("frame", EPUB, "Chapter shows in a sandboxed, script-free frame", async () => {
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

  await checks.run("hostile-script", HOSTILE, "None of the book's JavaScript ran", () => {
    const ran = page.documentElement.getAttribute("data-script-ran");
    return ran ? ["fail", `Book script ran (${ran}).`] : ["pass", "Inline, external, book-file, onload, onerror: none ran."];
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

  // Resource timing can't tell a load the CSP blocked from one that went out (Chromium records
  // both), so this checks the policy directly: remote loads added to the page now must each be
  // refused with a CSP violation. The Playwright test separately confirms nothing reached the
  // network layer.
  await checks.run("hostile-csp", HOSTILE, "The book's CSP refuses outside loads", async () => {
    const refused = new Set<string>();
    const onViolation = (event: SecurityPolicyViolationEvent) => {
      if (event.blockedURI.includes(HOSTILE_HOST)) refused.add(event.effectiveDirective.replace(/-elem$/, ""));
    };
    page.addEventListener("securitypolicyviolation", onViolation);
    const probe = (tag: string, attributes: Record<string, string>) => {
      const element = page.createElementNS("http://www.w3.org/1999/xhtml", tag);
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
      page.body.append(element);
    };
    probe("img", { src: `https://probe-img.${HOSTILE_HOST}/a.png`, alt: "" });
    probe("link", { rel: "stylesheet", href: `https://probe-css.${HOSTILE_HOST}/a.css` });
    probe("iframe", { src: `https://probe-frame.${HOSTILE_HOST}/`, title: "probe" });
    const wanted = ["img-src", "style-src", "frame-src"];
    for (let waited = 0; waited < 3000 && wanted.some((d) => !refused.has(d)); waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    page.removeEventListener("securitypolicyviolation", onViolation);

    const img = page.getElementById("remote-img") as HTMLImageElement | null;
    if (img && img.naturalWidth > 0) return ["fail", "The book's remote image loaded."];
    const missing = wanted.filter((d) => !refused.has(d));
    if (missing.length) return ["fail", `No CSP violation for: ${missing.join(", ")}. Refused: ${[...refused].join(", ") || "nothing"}.`];
    return ["pass", `Remote ${wanted.join(", ")} loads were each refused by the CSP; the book's remote image didn't load.`];
  });

  checks.set("hostile-link", HOSTILE, "Tap “Leave the book” in the test page (try it)", "waiting", "The app should catch the tap and stay put.");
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
    opened = await openPDF((await readAll(stored)).slice());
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

function findRootfile(containerXML: string): string {
  const rootfile = parseXML(containerXML).getElementsByTagNameNS("*", "rootfile")[0];
  const path = rootfile?.getAttribute("full-path");
  if (!path) throw new Error("container.xml has no rootfile");
  return path;
}

function parseXML(text: string, type: DOMParserSupportedType = "application/xml"): Document {
  const doc = new DOMParser().parseFromString(text, type);
  if (doc.getElementsByTagName("parsererror").length) {
    if (type === "application/xhtml+xml") return new DOMParser().parseFromString(text, "text/html");
    throw new Error("XML parse error");
  }
  return doc;
}

function resolvePath(from: string, href: string): string {
  const url = new URL(href, `https://epub.invalid/${from}`);
  return decodeURIComponent(url.pathname.slice(1));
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

