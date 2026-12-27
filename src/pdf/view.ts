// Shows a PDF's pages with PDF.js: a page at a time (two side by side on wide, landscape screens)
// or one long scroll. Each page is a canvas, a text layer (invisible, selectable text over the
// drawing, for selection, highlights and search marks) and a layer of links. The web counterpart of
// the native app's PDFKitView.swift.
//
// - Pages are drawn at the screen's pixel density, capped so a canvas stays under iOS Safari's
//   limit (about 16.7 million pixels).
// - In scroll mode only the pages near the screen are drawn; ones scrolled far away are released.
// - Highlights and search marks use the CSS Custom Highlight API over the text layer, so nothing in
//   it is changed. Selections are reported as character ranges in each page's text (model.ts).
// - Links never navigate: links within the document go to their page; web links are reported.

import type { PageViewport, PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
import { itemAt, pageText, spanOnPage, type OutlineNode, type PageText, type PDFHighlightSpan, type PDFTextRange } from "./model";
import { loadPDFJS } from "./pdfjs";

export type PDFLayout = "paged" | "scroll";
export type Zoom = "in" | "out" | "fit";

export interface PDFViewCallbacks {
  /** The reader moved: the page on screen (the left-hand one of two) and how far down it.
   *  `immediate` for deliberate moves (turns, links, jumps, layout changes), which shouldn't wait
   *  to be saved; scrolling can. */
  move(page: number, within: number, immediate: boolean): void;
  /** The text selection changed. */
  selection(selection: { ranges: PDFTextRange[]; text: string }): void;
  /** A link to a web address was tapped (and not followed). */
  webLink(url: string): void;
}

interface Slot {
  page: number;
  element: HTMLDivElement;
  canvas: HTMLCanvasElement;
  text: HTMLDivElement;
  links: HTMLDivElement;
  /** The current drawing, so a newer one can cancel it. */
  render: RenderTask | null;
  drawnAt: number; // the scale it was drawn at; 0: not drawn
  /** Text-layer spans, one per text item, and their strings. */
  divs: HTMLElement[];
  strs: string[];
}

const MAX_CANVAS_PIXELS = 16_000_000;
const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

export class PDFView {
  readonly pageCount: number;
  private readonly root: HTMLDivElement;
  private readonly track: HTMLDivElement;
  private layout: PDFLayout;
  private zoom = 1;
  private page = 0;
  private within = 0;
  private columns = 1;
  private scale = 1;
  /** Page sizes at scale 1, filled in as pages are loaded (page 1's size until then). */
  private sizes: { width: number; height: number }[] = [];
  private readonly slots = new Map<number, Slot>();
  private readonly texts = new Map<number, Promise<{ content: TextContent; text: PageText }>>();
  private readonly pages = new Map<number, Promise<PDFPageProxy>>();
  private highlights: PDFHighlightSpan[] = [];
  private match: PDFTextRange | null = null;
  private observer: IntersectionObserver | null = null;
  private readonly resize: ResizeObserver;
  private readonly listening = new AbortController();
  private scrollTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  constructor(
    private readonly document: PDFDocumentProxy,
    container: HTMLElement,
    options: { layout: PDFLayout; invert: boolean; page: number; within: number },
    private readonly callbacks: PDFViewCallbacks,
  ) {
    this.pageCount = document.numPages;
    this.layout = options.layout;
    this.page = Math.min(Math.max(0, options.page), this.pageCount - 1);
    this.within = options.within;
    this.root = container.ownerDocument.createElement("div");
    this.root.className = "pdf-view";
    this.root.tabIndex = -1;
    this.track = container.ownerDocument.createElement("div");
    this.track.className = "pdf-track";
    this.root.append(this.track);
    container.append(this.root);
    this.setInvert(options.invert);
    this.listen();
    this.resize = new ResizeObserver(() => this.relayout());
  }

  /** Lays out and shows the starting position. */
  async start(): Promise<void> {
    const first = await this.loadPage(0);
    const size = first.getViewport({ scale: 1 });
    this.sizes = Array.from({ length: this.pageCount }, () => ({ width: size.width, height: size.height }));
    if (this.destroyed) return;
    this.resize.observe(this.root);
    this.build();
  }

  destroy(): void {
    this.destroyed = true;
    this.listening.abort();
    this.resize.disconnect();
    this.observer?.disconnect();
    for (const slot of this.slots.values()) slot.render?.cancel();
    clearTimeout(this.scrollTimer);
    this.clearHighlightRegistry();
    this.root.remove();
  }

  // MARK: - Moving

  get currentPage(): number {
    return this.page;
  }

  /** Shows a page (from `within` of the way down it, in scroll mode). */
  go(page: number, within = 0): void {
    this.page = Math.min(Math.max(0, page), this.pageCount - 1);
    this.within = within;
    if (this.layout === "paged") this.showSpread();
    else this.scrollToPage(this.page, within);
    this.report(true);
  }

  /** Next or previous page (or pair of pages, when two are shown side by side). */
  turn(delta: number): void {
    if (this.layout === "scroll") {
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      this.root.scrollBy({ top: delta * this.root.clientHeight * 0.9, behavior: reduce ? "auto" : "smooth" });
      return;
    }
    const step = this.columns;
    const left = this.page - (this.page % step);
    const target = left + delta * step;
    if (target < 0 || target >= this.pageCount) return;
    this.go(target);
  }

  setLayout(layout: PDFLayout): void {
    if (layout === this.layout) return;
    this.layout = layout;
    this.zoom = 1;
    this.build();
  }

  setZoom(zoom: Zoom): void {
    if (zoom === "fit") this.zoom = 1;
    else {
      const index = ZOOM_STEPS.findIndex((z) => Math.abs(z - this.zoom) < 0.001);
      const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (index < 0 ? 4 : index) + (zoom === "in" ? 1 : -1)))];
      this.zoom = next;
    }
    this.relayout();
  }

  get zoomLevel(): number {
    return this.zoom;
  }

  /** "Dark Pages": white paper becomes the dark theme's background, black text its light grey. */
  setInvert(invert: boolean): void {
    this.root.classList.toggle("pdf-inverted", invert);
  }

  // MARK: - Text, highlights and marks

  /** A page's text (cached), as search, bookmarks and highlights count it. */
  async pageText(page: number): Promise<PageText> {
    return (await this.textContent(page)).text;
  }

  setHighlights(spans: PDFHighlightSpan[]): void {
    this.highlights = spans;
    this.drawHighlights();
  }

  /** Shows a page with some of its text on screen, marked (a search result) or not. */
  async showText(range: PDFTextRange, mark: boolean): Promise<void> {
    this.match = mark ? range : null;
    this.go(range.page);
    const slot = await this.waitForText(range.page);
    this.drawHighlights();
    if (!slot || this.layout !== "scroll") return;
    // Scroll mode: bring the text itself into view, not just its page.
    const dom = this.domRange(slot, range.start, range.end);
    const rect = dom?.getBoundingClientRect();
    if (rect && rect.height) {
      const top = rect.top - this.root.getBoundingClientRect().top + this.root.scrollTop;
      this.root.scrollTop = Math.max(0, top - this.root.clientHeight / 3);
    }
  }

  /** The selection, as character ranges on each page it covers, and its text. */
  selection(): { ranges: PDFTextRange[]; text: string } {
    const selection = this.root.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return { ranges: [], text: "" };
    const range = selection.getRangeAt(0);
    if (!this.root.contains(range.commonAncestorContainer)) return { ranges: [], text: "" };
    const ranges: PDFTextRange[] = [];
    for (const slot of [...this.slots.values()].sort((a, b) => a.page - b.page)) {
      if (!slot.divs.length || !range.intersectsNode(slot.text)) continue;
      const text = this.texts.get(slot.page);
      if (!text) continue;
      let start = Infinity;
      let end = -1;
      slot.divs.forEach((div, i) => {
        if (!range.intersectsNode(div)) return;
        const length = slot.strs[i].length;
        const from = div.contains(range.startContainer) ? offsetIn(div, range.startContainer, range.startOffset) : 0;
        const to = div.contains(range.endContainer) ? offsetIn(div, range.endContainer, range.endOffset) : length;
        if (to <= from) return;
        start = Math.min(start, this.startOf(slot.page, i) + from);
        end = Math.max(end, this.startOf(slot.page, i) + to);
      });
      if (end > start) ranges.push({ page: slot.page, start, end });
    }
    return { ranges, text: ranges.length ? selection.toString() : "" };
  }

  clearSelection(): void {
    this.root.ownerDocument.getSelection()?.removeAllRanges();
  }

  // MARK: - Outline and thumbnails

  /** The document's outline (at most 5,000 entries, 32 levels deep), with each entry's page. */
  async outline(): Promise<OutlineNode[]> {
    type Item = { title: string; dest: string | unknown[] | null; items: Item[] };
    const items = ((await this.document.getOutline().catch(() => null)) ?? []) as Item[];
    let budget = 5000;
    const resolve = async (list: Item[], depth: number): Promise<OutlineNode[]> => {
      if (depth >= 32) return [];
      const nodes: OutlineNode[] = [];
      for (const item of list) {
        if (budget-- <= 0) break;
        nodes.push({
          title: item.title?.trim() || "Untitled",
          page: await this.destinationPage(item.dest),
          children: await resolve(item.items ?? [], depth + 1),
        });
      }
      return nodes;
    };
    return resolve(items, 0);
  }

  /** A small picture of a page, `width` CSS pixels wide. */
  async thumbnail(page: number, width: number): Promise<HTMLCanvasElement> {
    const proxy = await this.loadPage(page);
    const base = proxy.getViewport({ scale: 1 });
    const density = Math.min(2, devicePixelRatio || 1);
    const viewport = proxy.getViewport({ scale: (width / base.width) * density });
    const canvas = this.root.ownerDocument.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${width}px`;
    await proxy.render({ canvas, viewport }).promise;
    return canvas;
  }

  // MARK: - Layout

  private build(): void {
    this.observer?.disconnect();
    this.observer = null;
    for (const slot of this.slots.values()) slot.render?.cancel();
    this.slots.clear();
    this.track.replaceChildren();
    this.root.classList.toggle("pdf-paged", this.layout === "paged");
    this.root.classList.toggle("pdf-scroll", this.layout === "scroll");
    this.computeScale();
    if (this.layout === "paged") {
      this.showSpread();
    } else {
      for (let page = 0; page < this.pageCount; page++) {
        const slot = this.makeSlot(page);
        this.track.append(slot.element);
      }
      this.observer = new IntersectionObserver((entries) => this.onVisibility(entries), { root: this.root, rootMargin: "150% 0px" });
      for (const slot of this.slots.values()) this.observer.observe(slot.element);
      this.scrollToPage(this.page, this.within);
    }
    this.report(true);
  }

  /** New size or zoom: same pages, same place. */
  private relayout(): void {
    if (!this.sizes.length || this.destroyed) return;
    const page = this.page;
    const within = this.within;
    this.computeScale();
    if (this.layout === "paged") {
      this.showSpread();
    } else {
      for (const slot of this.slots.values()) {
        this.sizeSlot(slot);
        if (slot.drawnAt) void this.draw(slot);
      }
      this.scrollToPage(page, within);
    }
  }

  private computeScale(): void {
    const width = Math.max(100, this.root.clientWidth);
    const height = Math.max(100, this.root.clientHeight);
    const size = this.sizes[this.page] ?? this.sizes[0];
    if (this.layout === "paged") {
      this.columns = width >= 900 && width >= height && this.pageCount > 1 ? 2 : 1;
      const gap = 16;
      const fit = Math.min((width - gap * (this.columns + 1)) / (size.width * this.columns), (height - gap * 2) / size.height);
      this.scale = fit * this.zoom;
    } else {
      this.columns = 1;
      const fit = Math.min(width - 24, 1000) / size.width;
      this.scale = fit * this.zoom;
    }
  }

  private showSpread(): void {
    const left = this.page - (this.page % this.columns);
    const shown = [left, left + 1].slice(0, this.columns).filter((p) => p < this.pageCount);
    for (const [page, slot] of this.slots) {
      if (!shown.includes(page)) {
        slot.render?.cancel();
        this.slots.delete(page);
      }
    }
    this.track.replaceChildren(
      ...shown.map((page) => {
        const slot = this.slots.get(page) ?? this.makeSlot(page);
        this.sizeSlot(slot);
        void this.draw(slot);
        return slot.element;
      }),
    );
    this.root.classList.toggle("pdf-zoomed", this.zoom > 1);
    this.root.scrollTo(0, 0);
    this.drawHighlights();
  }

  private makeSlot(page: number): Slot {
    const doc = this.root.ownerDocument;
    const element = doc.createElement("div");
    element.className = "pdf-page";
    element.dataset.page = String(page);
    // A labelled group (not an image): it holds the page's text and its links.
    element.setAttribute("role", "group");
    element.setAttribute("aria-label", `Page ${page + 1}`);
    const canvas = doc.createElement("canvas");
    const text = doc.createElement("div");
    text.className = "textLayer";
    const links = doc.createElement("div");
    links.className = "pdf-links";
    element.append(canvas, text, links);
    const slot: Slot = { page, element, canvas, text, links, render: null, drawnAt: 0, divs: [], strs: [] };
    this.slots.set(page, slot);
    this.sizeSlot(slot);
    return slot;
  }

  private sizeSlot(slot: Slot): void {
    const size = this.sizes[slot.page] ?? this.sizes[0];
    slot.element.style.width = `${Math.floor(size.width * this.scale)}px`;
    slot.element.style.height = `${Math.floor(size.height * this.scale)}px`;
    slot.element.style.setProperty("--scale-factor", String(this.scale));
    slot.element.style.setProperty("--total-scale-factor", String(this.scale));
  }

  private onVisibility(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const slot = this.slots.get(Number((entry.target as HTMLElement).dataset.page));
      if (!slot) continue;
      if (entry.isIntersecting) {
        if (Math.abs(slot.drawnAt - this.scale) > 1e-6) void this.draw(slot);
      } else if (slot.drawnAt) {
        // Far from the screen: let go of the drawing.
        slot.render?.cancel();
        slot.canvas.width = 0;
        slot.canvas.height = 0;
        slot.text.replaceChildren();
        slot.links.replaceChildren();
        slot.divs = [];
        slot.strs = [];
        slot.drawnAt = 0;
      }
    }
  }

  private scrollToPage(page: number, within: number): void {
    const slot = this.slots.get(page);
    if (!slot) return;
    this.root.scrollTop = slot.element.offsetTop + within * slot.element.offsetHeight - 8;
  }

  // MARK: - Drawing a page

  private async draw(slot: Slot): Promise<void> {
    const scale = this.scale;
    slot.render?.cancel();
    const page = await this.loadPage(slot.page);
    if (this.destroyed || this.slots.get(slot.page) !== slot || scale !== this.scale) return;
    const base = page.getViewport({ scale: 1 });
    // A page whose size differs from page 1's: correct its slot.
    const known = this.sizes[slot.page];
    if (Math.abs(known.width - base.width) > 0.5 || Math.abs(known.height - base.height) > 0.5) {
      this.sizes[slot.page] = { width: base.width, height: base.height };
      this.sizeSlot(slot);
    }
    const viewport = page.getViewport({ scale });
    const density = Math.min(devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
    const drawing = page.getViewport({ scale: scale * density });
    const canvas = slot.canvas;
    canvas.width = Math.floor(drawing.width);
    canvas.height = Math.floor(drawing.height);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const task = page.render({ canvas, viewport: drawing });
    slot.render = task;
    try {
      await task.promise;
    } catch (error) {
      if ((error as { name?: string })?.name !== "RenderingCancelledException") console.error("couldn't draw a PDF page", error);
      return;
    }
    if (slot.render !== task) return;
    slot.render = null;
    slot.drawnAt = scale;
    await this.layText(slot, page, viewport);
    await this.layLinks(slot, page, viewport);
  }

  private async layText(slot: Slot, page: PDFPageProxy, viewport: PageViewport): Promise<void> {
    const pdfjs = await loadPDFJS();
    const { content } = await this.textContent(slot.page);
    slot.text.replaceChildren();
    const layer = new pdfjs.TextLayer({ textContentSource: content, container: slot.text, viewport });
    await layer.render();
    slot.divs = layer.textDivs;
    slot.strs = layer.textContentItemsStr;
    void page; // the page is drawn; its text layer is ready
    this.drawHighlights();
  }

  private async layLinks(slot: Slot, page: PDFPageProxy, viewport: PageViewport): Promise<void> {
    const annotations = (await page.getAnnotations({ intent: "display" }).catch(() => [])) as {
      subtype?: string;
      rect?: number[];
      url?: string;
      unsafeUrl?: string;
      dest?: string | unknown[];
    }[];
    slot.links.replaceChildren();
    for (const annotation of annotations) {
      if (annotation.subtype !== "Link" || !annotation.rect) continue;
      const url = annotation.url ?? annotation.unsafeUrl;
      if (!url && !annotation.dest) continue;
      const [x1, y1] = viewport.convertToViewportPoint(annotation.rect[0], annotation.rect[1]) as number[];
      const [x2, y2] = viewport.convertToViewportPoint(annotation.rect[2], annotation.rect[3]) as number[];
      const link = this.root.ownerDocument.createElement("button");
      link.type = "button";
      link.className = "pdf-link";
      link.setAttribute("aria-label", url ? `Web link: ${url}` : "Link");
      Object.assign(link.style, {
        left: `${Math.min(x1, x2)}px`,
        top: `${Math.min(y1, y2)}px`,
        width: `${Math.abs(x2 - x1)}px`,
        height: `${Math.abs(y2 - y1)}px`,
      });
      link.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (url) this.callbacks.webLink(url);
        else void this.destinationPage(annotation.dest!).then((target) => target !== null && this.go(target));
      });
      slot.links.append(link);
    }
  }

  // MARK: - Highlights

  private drawHighlights(): void {
    const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
    if (!registry || typeof Highlight !== "function") return;
    const highlighted: Range[] = [];
    const marked: Range[] = [];
    for (const slot of this.slots.values()) {
      if (!slot.divs.length) continue;
      const text = this.cachedText(slot.page);
      if (!text) continue;
      for (const span of this.highlights) {
        const part = spanOnPage(span, slot.page, text.text.length);
        const range = part && this.domRange(slot, part.start, part.end);
        if (range) highlighted.push(range);
      }
      if (this.match?.page === slot.page) {
        const range = this.domRange(slot, this.match.start, this.match.end);
        if (range) marked.push(range);
      }
    }
    registry.set("pdf-highlight", new Highlight(...highlighted));
    registry.set("pdf-search", new Highlight(...marked));
  }

  private clearHighlightRegistry(): void {
    if (typeof CSS === "undefined" || !CSS.highlights) return;
    CSS.highlights.delete("pdf-highlight");
    CSS.highlights.delete("pdf-search");
  }

  /** Characters [start, end) of a drawn page's text, as a DOM range over its text layer. */
  private domRange(slot: Slot, start: number, end: number): Range | null {
    const text = this.cachedText(slot.page);
    if (!text || !slot.divs.length) return null;
    const lengths = slot.strs.map((s) => s.length);
    const from = itemAt(text, lengths, start);
    const to = itemAt(text, lengths, Math.max(start, end));
    if (!from || !to) return null;
    const range = this.root.ownerDocument.createRange();
    try {
      setBoundary(range, "start", slot.divs[from.item], from.offset);
      setBoundary(range, "end", slot.divs[to.item], to.offset);
    } catch {
      return null;
    }
    return range.collapsed ? null : range;
  }

  private startOf(page: number, item: number): number {
    return this.cachedText(page)?.starts[item] ?? 0;
  }

  // MARK: - Input

  private listen(): void {
    const signal = this.listening.signal;
    // Scroll mode: report where the reader is as they scroll.
    this.root.addEventListener(
      "scroll",
      () => {
        if (this.layout !== "scroll") return;
        clearTimeout(this.scrollTimer);
        this.scrollTimer = setTimeout(() => this.trackScroll(), 120);
      },
      { passive: true, signal },
    );

    // Trackpad swipes and mouse wheels: one page per gesture (pages mode, not zoomed in).
    let wheelTotal = 0;
    let wheelLocked = false;
    let wheelTimer: ReturnType<typeof setTimeout> | undefined;
    this.root.addEventListener(
      "wheel",
      (event) => {
        if (this.layout !== "paged" || this.zoom > 1 || event.ctrlKey) return;
        event.preventDefault();
        clearTimeout(wheelTimer);
        wheelTimer = setTimeout(() => {
          wheelTotal = 0;
          wheelLocked = false;
        }, 200);
        if (wheelLocked) return;
        wheelTotal += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (Math.abs(wheelTotal) > 30) {
          wheelLocked = true;
          this.turn(wheelTotal > 0 ? 1 : -1);
        }
      },
      { passive: false, signal },
    );

    // iPhone: swipe, or tap the outer thirds (pages mode, not zoomed in; links and selection work).
    let touch: { x: number; y: number; time: number } | null = null;
    this.root.addEventListener(
      "touchstart",
      (event) => {
        const t = event.touches[0];
        touch = event.touches.length === 1 ? { x: t.clientX, y: t.clientY, time: Date.now() } : null;
      },
      { passive: true, signal },
    );
    this.root.addEventListener(
      "touchend",
      (event) => {
        const start = touch;
        touch = null;
        if (this.layout !== "paged" || this.zoom > 1 || !start) return;
        if (!this.root.ownerDocument.getSelection()?.isCollapsed) return;
        const t = event.changedTouches[0];
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        const elapsed = Date.now() - start.time;
        if (Math.abs(dx) > 40 && Math.abs(dx) > 1.5 * Math.abs(dy) && elapsed < 800) {
          this.turn(dx < 0 ? 1 : -1);
        } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && elapsed < 300) {
          if ((event.target as Element | null)?.closest?.(".pdf-link")) return;
          const box = this.root.getBoundingClientRect();
          const x = start.x - box.left;
          if (x < box.width * 0.3) this.turn(-1);
          else if (x > box.width * 0.7) this.turn(1);
        }
      },
      { passive: true, signal },
    );

    this.root.ownerDocument.addEventListener(
      "selectionchange",
      () => {
        const selection = this.selection();
        this.callbacks.selection(selection);
      },
      { signal },
    );
  }

  private trackScroll(): void {
    const top = this.root.scrollTop + this.root.clientHeight * 0.3;
    let current = this.page;
    for (const slot of this.slots.values()) {
      const { offsetTop, offsetHeight } = slot.element;
      if (offsetTop <= top && offsetTop + offsetHeight > top) {
        current = slot.page;
        break;
      }
    }
    const slot = this.slots.get(current);
    this.page = current;
    this.within = slot ? Math.min(1, Math.max(0, (this.root.scrollTop - slot.element.offsetTop) / slot.element.offsetHeight)) : 0;
    this.report();
  }

  private report(immediate = false): void {
    this.callbacks.move(this.page, this.layout === "scroll" ? this.within : 0, immediate);
  }

  // MARK: - Loading

  private loadPage(index: number): Promise<PDFPageProxy> {
    let page = this.pages.get(index);
    if (!page) {
      page = this.document.getPage(index + 1);
      this.pages.set(index, page);
    }
    return page;
  }

  private textContent(index: number): Promise<{ content: TextContent; text: PageText }> {
    let text = this.texts.get(index);
    if (!text) {
      text = this.loadPage(index)
        .then((page) => page.getTextContent())
        .then((content) => {
          const items = content.items.filter((item): item is (typeof content.items)[number] & { str: string } => "str" in item);
          return { content, text: pageText(items) };
        });
      text.then((t) => this.settled.set(index, t.text), () => this.texts.delete(index));
      this.texts.set(index, text);
    }
    return text;
  }

  /** Page texts that have finished loading, for drawing synchronously. */
  private readonly settled = new Map<number, PageText>();

  private cachedText(page: number): PageText | undefined {
    return this.settled.get(page);
  }

  private async waitForText(page: number): Promise<Slot | null> {
    await this.textContent(page);
    for (let tries = 0; tries < 50; tries++) {
      const slot = this.slots.get(page);
      if (slot?.divs.length) return slot;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return this.slots.get(page) ?? null;
  }

  /** The page index a destination (named, or an explicit array) leads to, or null. */
  private async destinationPage(dest: string | unknown[] | null | undefined): Promise<number | null> {
    try {
      const explicit = typeof dest === "string" ? await this.document.getDestination(dest) : dest;
      const target = explicit?.[0];
      if (target === undefined || target === null) return null;
      if (typeof target === "number") return target < this.pageCount ? target : null;
      return await this.document.getPageIndex(target as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
    } catch {
      return null;
    }
  }
}

/** A boundary inside a text-layer span, at a character offset in its text. */
function setBoundary(range: Range, which: "start" | "end", div: HTMLElement, offset: number): void {
  const node = div.firstChild;
  if (node && node.nodeType === Node.TEXT_NODE) {
    const at = Math.min(offset, (node as Text).length);
    if (which === "start") range.setStart(node, at);
    else range.setEnd(node, at);
  } else if (which === "start") range.setStart(div, 0);
  else range.setEnd(div, div.childNodes.length);
}

/** A DOM boundary (node, offset) inside a text-layer span, as a character offset in its text. */
function offsetIn(div: HTMLElement, node: Node, offset: number): number {
  if (node.nodeType === Node.TEXT_NODE) return offset;
  if (node === div) return offset === 0 ? 0 : (div.textContent ?? "").length;
  return 0;
}
