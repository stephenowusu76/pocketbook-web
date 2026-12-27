// The reader's page script: lays out a chapter as pages (or one scrolling column), turns pages,
// and keeps the reader's place. A port of the native app's Reader/Resources/reader.js.
//
// The native script ran inside the page, in WebKit's separate "client" world. Here it runs in
// the app's page and works on the book frame's document from outside: the frame is same-origin,
// and the book's own scripts are blocked by its CSP (see bookContentSecurityPolicy). Phase 0
// confirmed on a real iPhone that the app can style the page, measure it, draw highlights in it
// and hear its events.

import type { HighlightSpan } from "./annotations";
import READER_CSS from "./page.css?raw";
import type { PageStyle } from "./settings";

export interface Progress {
  /** Fraction of the chapter read, 0…1. */
  progression: number;
  /** Paged mode: current screen, and how many there are. -1 in scroll mode. */
  page: number;
  pageCount: number;
  /** First character on screen, and first after it ("" on a chapter's last page). */
  anchor: string;
  endAnchor: string;
  /** Opening words on screen. */
  snippet: string;
}

export interface SearchMatch {
  offset: number;
  length: number;
  occurrence: number;
  query: string;
}

export type { HighlightSpan };

export interface RestoreOptions {
  fraction?: number;
  fragment?: string;
  anchor?: string;
  style?: PageStyle;
  highlights?: HighlightSpan[];
  match?: SearchMatch;
}

export interface PageCallbacks {
  progress(progress: Progress): void;
  /** Turned past either end of the chapter. */
  edge(direction: "next" | "previous"): void;
  selection?(state: { active: boolean; highlights: string[] }): void;
}

export interface ReaderPage {
  restore(options: RestoreOptions): Progress | undefined;
  applySettings(style: PageStyle): void;
  setHighlights(list: HighlightSpan[]): void;
  selection(): { start: string; end: string; text: string } | null;
  clearSelection(): void;
  turn(delta: number): void;
  /** Is this anchor's character on the current screen? (For tests and bookmarks.) */
  isOnScreen(anchor: string): boolean;
  /** Removes the script's listeners and styles. */
  detach(): void;
}

type FrameWindow = Window & typeof globalThis & { Highlight?: typeof Highlight };

export function attachPage(frame: HTMLIFrameElement, initialStyle: PageStyle, callbacks: PageCallbacks): ReaderPage {
  const win = frame.contentWindow as FrameWindow;
  const doc = frame.contentDocument!;
  const root = doc.documentElement;
  const head = doc.head ?? root;
  const body = () => doc.body ?? root;
  const scroller = () => doc.scrollingElement ?? root;
  const listening = new AbortController();
  const signal = listening.signal;

  let style = initialStyle;
  let ready = false; // the saved position has been restored; until then, don't report
  let page = 0; // paged mode: current screen
  let pageCount = 1;
  let lastAnchor: string | null = null; // where the reader is, kept stable across re-layouts
  let topInset = 0;

  // -----------------------------------------------------------------------------------------------
  // Setup

  // Book pages are sandboxed with scripts allowed (so their events reach the app; the CSP still
  // runs none of the book's scripts), which makes the browser hide <noscript> content, and no CSS
  // can override that. Readers without scripts should see it, as in the native app, so it's
  // unwrapped in place. The text keeps its order, so search offsets still line up; anchors are
  // taken after this, so they stay stable between visits.
  for (const noscript of [...doc.getElementsByTagName("noscript")]) {
    const shown = doc.createElementNS(noscript.namespaceURI ?? "http://www.w3.org/1999/xhtml", "span");
    shown.setAttribute("style", "display: contents");
    shown.setAttribute("data-lr-noscript", "");
    while (noscript.firstChild) shown.append(noscript.firstChild);
    noscript.replaceWith(shown);
  }

  const baseStyle = doc.createElement("style");
  baseStyle.textContent = READER_CSS;
  const userStyle = doc.createElement("style");
  head.append(baseStyle, userStyle); // after the book's own styles

  // -----------------------------------------------------------------------------------------------
  // Styles and layout

  function render() {
    root.classList.toggle("lr-paged", style.paginated);
    root.classList.toggle("lr-scroll", !style.paginated);

    let css = `
:root { font-size: ${style.fontScale * 100}% !important; }
html, body { background-color: ${style.background} !important; }
body { color: ${style.text}; line-height: ${style.lineHeight} !important; }
body :is(p, li, blockquote, dd, dt, div, td, th) { line-height: inherit !important; }
::selection { background-color: ${style.link}55; }`;
    if (style.forceColors) {
      css += `
body, body * { color: ${style.text} !important; background-color: transparent !important; }
body a, body a * { color: ${style.link} !important; }`;
    }
    if (style.fontFamily) {
      css += `
body, body *:not(pre, code, kbd, samp, tt, pre *, code *) { font-family: ${style.fontFamily} !important; }`;
    }
    userStyle.textContent = css;
  }

  function layout() {
    const w = win.innerWidth;
    const h = win.innerHeight;
    const em = parseFloat(win.getComputedStyle(root).fontSize) || 16;
    const set = (name: string, value: string) => root.style.setProperty(name, value);

    let side = Math.max(16, Math.round(w * style.margin));
    topInset = Math.round(Math.max(20, Math.min(56, h * 0.05)));
    set("--lr-top", `${topInset}px`);

    doc.getElementById("lr-virtual-column")?.remove();

    if (!style.paginated) {
      set("--lr-side", `${side}px`);
      pageCount = 1;
      page = 0;
      return;
    }

    // Two pages side by side on wide, landscape windows; lines no longer than ~36em either way.
    const columns = w >= 900 && w >= h ? 2 : 1;
    const perColumn = w / columns;
    const maxLine = 36 * em;
    if (perColumn - 2 * side > maxLine) side = Math.floor((perColumn - maxLine) / 2);

    set("--lr-height", `${h}px`);
    set("--lr-bottom", `${topInset}px`);
    set("--lr-side", `${side}px`);
    set("--lr-columns", String(columns));
    set("--lr-column-width", `${perColumn}px`);
    set("--lr-content-height", `${h - 2 * topInset}px`);

    // Each column (margins included) is exactly w / columns wide, so one screen is exactly w.
    if (columns === 2 && Math.round(scroller().scrollWidth / perColumn) % 2 === 1) {
      const filler = doc.createElement("div");
      filler.id = "lr-virtual-column";
      body().append(filler);
    }
    pageCount = Math.max(1, Math.round(scroller().scrollWidth / w));
    page = Math.min(page, pageCount - 1);
  }

  // -----------------------------------------------------------------------------------------------
  // Moving

  /** Smooth page turns and scrolling, unless the reader has asked for less motion. */
  const smooth = (): ScrollBehavior => (win.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

  function goToPage(target: number, animated = false) {
    page = Math.max(0, Math.min(target, pageCount - 1));
    win.scrollTo({ left: page * win.innerWidth, top: 0, behavior: animated ? smooth() : "auto" });
  }

  function turn(delta: number) {
    if (!ready) return;
    if (!style.paginated) {
      win.scrollBy({ top: delta * (win.innerHeight - 2 * topInset), behavior: smooth() });
      return;
    }
    const target = page + delta;
    if (target < 0) return callbacks.edge("previous");
    if (target >= pageCount) return callbacks.edge("next");
    goToPage(target, true);
    report();
  }

  /** Puts a rect (in the frame's viewport coordinates) on screen. */
  function reveal(rect: DOMRect | DOMRectReadOnly) {
    if (style.paginated) goToPage(Math.floor((rect.left + win.scrollX + 1) / win.innerWidth));
    else win.scrollTo(0, Math.max(0, rect.top + win.scrollY));
  }

  function progression(): number {
    if (style.paginated) return pageCount > 1 ? page / (pageCount - 1) : 0;
    const max = scroller().scrollHeight - win.innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, win.scrollY / max)) : 0;
  }

  // -----------------------------------------------------------------------------------------------
  // Anchors: "i/j/k:offset", child-node indices from <body> down to a text node, then a character.
  // They name the first character on screen, so the same sentence comes back after re-layout.

  function textNodes(): Text[] {
    const nodes: Text[] = [];
    const walker = doc.createTreeWalker(body(), NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        /\S/.test((node as Text).data) && !node.parentElement?.closest("script, style, head")
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP,
    });
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    return nodes;
  }

  function rects(node: Node, from: number, to: number): DOMRectList {
    const range = doc.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    return range.getClientRects();
  }

  /** Is this rect on the current screen or after it? (`screens` = 1: after it.) */
  function isAtOrPastScreen(rect: DOMRect, screens = 0): boolean {
    if (style.paginated) return rect.left + win.scrollX >= (page + screens) * win.innerWidth - 1;
    return screens ? rect.top >= win.innerHeight - 1 : rect.bottom > 1;
  }

  /** First character (as node and offset) passing `test`; positions only grow through the document. */
  function firstPosition(test: (rect: DOMRect) => boolean): { node: Text; offset: number } | null {
    const nodes = textNodes();
    let lo = 0;
    let hi = nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const r = rects(nodes[mid], 0, nodes[mid].length);
      if (r.length && test(r[r.length - 1])) hi = mid;
      else lo = mid + 1;
    }
    if (lo >= nodes.length) return null;

    const node = nodes[lo];
    let a = 0;
    let b = node.length - 1;
    while (a < b) {
      const mid = (a + b) >> 1;
      const r = rects(node, mid, mid + 1);
      if (r.length && test(r[0])) b = mid;
      else a = mid + 1;
    }
    return { node, offset: a };
  }

  const anchorOf = (node: Node, offset: number) => `${pathOf(node)}:${offset}`;

  function currentAnchor(): string | null {
    const p = firstPosition((r) => isAtOrPastScreen(r));
    return p ? anchorOf(p.node, p.offset) : null;
  }

  /** The first character after this screen: where the next page starts. */
  function endAnchor(): string | null {
    const p = firstPosition((r) => isAtOrPastScreen(r, 1));
    return p ? anchorOf(p.node, p.offset) : null;
  }

  function pathOf(node: Node): string {
    const parts: number[] = [];
    for (let n: Node | null = node; n && n !== body() && n.parentNode; n = n.parentNode) {
      parts.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
    }
    return parts.join("/");
  }

  /** Anchor → { node, offset }, with the offset clamped to the node. */
  function positionOf(anchor: string): { node: Node; offset: number } | null {
    const [path, offsetText] = String(anchor).split(":");
    let node: Node | undefined = body();
    for (const part of (path || "").split("/")) {
      if (part === "") continue;
      node = node?.childNodes[Number(part)];
    }
    if (!node) return null;
    const max = node.nodeType === Node.TEXT_NODE ? (node as Text).length : node.childNodes.length;
    return { node, offset: Math.min(Math.max(0, Number(offsetText) || 0), max) };
  }

  function rectForAnchor(anchor: string): DOMRect | null {
    const p = positionOf(anchor);
    if (!p) return null;
    if (p.node.nodeType === Node.TEXT_NODE && (p.node as Text).length > 0) {
      const offset = Math.min(p.offset, (p.node as Text).length - 1);
      const r = rects(p.node, offset, offset + 1);
      if (r.length) return r[0];
    }
    const element = p.node.nodeType === Node.ELEMENT_NODE ? (p.node as Element) : p.node.parentElement;
    return element ? element.getBoundingClientRect() : null;
  }

  /** Opening words from an anchor onward, for bookmark titles. */
  function snippetFrom(anchor: string | null, length = 160): string {
    const p = anchor ? positionOf(anchor) : null;
    if (!p) return "";
    let text = "";
    const walker = doc.createTreeWalker(body(), NodeFilter.SHOW_TEXT);
    walker.currentNode = p.node;
    let node: Node | null = p.node.nodeType === Node.TEXT_NODE ? p.node : walker.nextNode();
    let offset = p.node.nodeType === Node.TEXT_NODE ? p.offset : 0;
    while (node && text.length < length * 2) {
      if (!node.parentElement?.closest("script, style")) text += (node as Text).data.slice(offset);
      offset = 0;
      node = walker.nextNode();
    }
    text = text.replace(/\s+/g, " ").trim();
    if (text.length > length) text = text.slice(0, length).replace(/\s+\S*$/, "") + "…";
    // The page may start in the middle of a word (it was split across pages).
    const midWord = p.node.nodeType === Node.TEXT_NODE && p.offset > 0 && /\S/.test((p.node as Text).data[p.offset - 1]);
    return midWord ? "…" + text : text;
  }

  // -----------------------------------------------------------------------------------------------
  // Highlights and search matches, drawn with the CSS Custom Highlight API: it styles ranges
  // without touching the DOM, so anchors (child-node paths) stay valid.

  const FrameHighlight = win.Highlight ?? (typeof Highlight === "function" ? Highlight : undefined);
  const canHighlight = !!win.CSS?.highlights && !!FrameHighlight;
  let highlights: { id: string; range: Range }[] = [];

  function rangeBetween(start: string, end: string): Range | null {
    const a = positionOf(start);
    const b = positionOf(end);
    if (!a || !b) return null;
    const range = doc.createRange();
    try {
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
    } catch {
      return null;
    }
    return range.collapsed ? null : range;
  }

  function setHighlights(list: HighlightSpan[]) {
    highlights = (list || [])
      .map((h) => ({ id: h.id, range: rangeBetween(h.start, h.end) }))
      .filter((h): h is { id: string; range: Range } => h.range !== null);
    if (canHighlight) win.CSS.highlights.set("lr-highlight", new FrameHighlight!(...highlights.map((h) => h.range)));
  }

  /** Character offset in the body's text (all text nodes joined, as the engine's search counts
   *  them) → range. */
  function rangeAtTextOffset(offset: number, length: number): Range | null {
    const walker = doc.createTreeWalker(body(), NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    let position = 0;
    let started = false;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const next = position + node.length;
      if (!started && offset < next) {
        range.setStart(node, offset - position);
        started = true;
      }
      if (started && offset + length <= next) {
        range.setEnd(node, offset + length - position);
        return range;
      }
      position = next;
    }
    return null;
  }

  /** The search match asked for: by offset, checked against the query; failing that, the
   *  same-numbered match of the query in the page's own text. */
  function matchRange(match: SearchMatch): Range | null {
    const words = String(match.query).trim().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("\\s+"), "giu");

    const byOffset = rangeAtTextOffset(match.offset, match.length);
    if (byOffset) {
      pattern.lastIndex = 0;
      const text = byOffset.toString();
      const found = pattern.exec(text);
      if (found && found.index === 0 && found[0].length === text.length) return byOffset;
    }

    let text = "";
    const walker = doc.createTreeWalker(body(), NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) text += (walker.currentNode as Text).data;
    pattern.lastIndex = 0;
    let found: RegExpExecArray | null;
    for (let n = 0; (found = pattern.exec(text)); n++) {
      if (n === match.occurrence) return rangeAtTextOffset(found.index, found[0].length);
    }
    return null;
  }

  function showSearchMatch(range: Range): DOMRect {
    if (canHighlight) win.CSS.highlights.set("lr-search", new FrameHighlight!(range));
    const r = range.getClientRects();
    return r.length ? r[0] : range.getBoundingClientRect();
  }

  // -----------------------------------------------------------------------------------------------
  // Selection

  function selectionRange(): Range | null {
    const selection = win.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    return body().contains(range.commonAncestorContainer) ? range : null;
  }

  /** Highlights the range touches. */
  function highlightsTouching(range: Range): string[] {
    return highlights
      .filter((h) => {
        try {
          return (
            h.range.comparePoint(range.endContainer, range.endOffset) !== -1 &&
            h.range.comparePoint(range.startContainer, range.startOffset) !== 1
          );
        } catch {
          return false;
        }
      })
      .map((h) => h.id);
  }

  let lastSelection = "";
  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  doc.addEventListener(
    "selectionchange",
    () => {
      clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        const range = selectionRange();
        const message = { active: !!range, highlights: range ? highlightsTouching(range) : [] };
        const key = JSON.stringify(message);
        if (key !== lastSelection) {
          lastSelection = key;
          callbacks.selection?.(message);
        }
      }, 120);
    },
    { signal },
  );

  // -----------------------------------------------------------------------------------------------
  // Reporting

  function report({ keepAnchor = false } = {}): Progress | undefined {
    if (!ready) return undefined;
    if (!keepAnchor || !lastAnchor) lastAnchor = currentAnchor() ?? lastAnchor;
    const progress: Progress = {
      progression: progression(),
      page: style.paginated ? page : -1,
      pageCount: style.paginated ? pageCount : -1,
      anchor: lastAnchor ?? "",
      endAnchor: endAnchor() ?? "",
      snippet: snippetFrom(lastAnchor),
    };
    callbacks.progress(progress);
    return progress;
  }

  /** Re-lay out and put the same text back on screen (after a resize or a settings change). */
  function relayout() {
    const anchor = lastAnchor;
    layout();
    const rect = anchor ? rectForAnchor(anchor) : null;
    if (rect) reveal(rect);
    else goToPage(page);
    report({ keepAnchor: true });
  }

  // -----------------------------------------------------------------------------------------------
  // Input

  // Settles on whole pages after anything else scrolls (e.g. selecting text past the edge), and
  // reports scrolling in scroll mode.
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  win.addEventListener(
    "scroll",
    () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        if (!ready) return;
        if (!style.paginated) return void report();
        const w = win.innerWidth;
        if (Math.abs(win.scrollX - page * w) > 1) {
          goToPage(Math.round(win.scrollX / w));
          report();
        }
      }, 200);
    },
    { passive: true, signal },
  );

  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  win.addEventListener(
    "resize",
    () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => ready && relayout(), 100);
    },
    { signal },
  );

  // Keyboard, while the page has focus (the reader screen handles keys when it has focus).
  doc.addEventListener("keydown", (event) => handleKey(event), { signal });

  function handleKey(event: KeyboardEvent): boolean {
    if (!style.paginated || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return false;
    const space = event.key === " ";
    const next = ["ArrowRight", "ArrowDown", "PageDown"].includes(event.key) || (space && !event.shiftKey);
    const previous = ["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key) || (space && event.shiftKey);
    if (!next && !previous) return false;
    event.preventDefault();
    turn(next ? 1 : -1);
    return true;
  }

  // Trackpad swipes and mouse wheels: one page per gesture.
  let wheelTotal = 0;
  let wheelLocked = false;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  win.addEventListener(
    "wheel",
    (event) => {
      if (!style.paginated) return;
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
        turn(wheelTotal > 0 ? 1 : -1);
      }
    },
    { passive: false, signal },
  );

  // iPhone: swipe left/right, or tap the outer thirds of the page.
  let touch: { x: number; y: number; time: number } | null = null;
  doc.addEventListener(
    "touchstart",
    (event) => {
      const t = event.touches[0];
      touch = event.touches.length === 1 ? { x: t.clientX, y: t.clientY, time: Date.now() } : null;
    },
    { passive: true, signal },
  );
  doc.addEventListener(
    "touchend",
    (event) => {
      const start = touch;
      touch = null;
      if (!style.paginated || !start || !win.getSelection()?.isCollapsed) return;
      const t = event.changedTouches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      const elapsed = Date.now() - start.time;
      if (Math.abs(dx) > 40 && Math.abs(dx) > 1.5 * Math.abs(dy) && elapsed < 800) {
        turn(dx < 0 ? 1 : -1);
      } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && elapsed < 300) {
        if ((event.target as Element | null)?.closest?.("a[href]")) return; // let links work
        const w = win.innerWidth;
        if (start.x < w * 0.3) turn(-1);
        else if (start.x > w * 0.7) turn(1);
      }
    },
    { passive: true, signal },
  );

  // -----------------------------------------------------------------------------------------------
  // Start

  render();
  layout();

  return {
    // Shows the chapter at a search match, else an element id, else an anchor, else a fraction of
    // the way through.
    restore(options) {
      if (options.style) {
        style = options.style;
        render();
      }
      layout();
      setHighlights(options.highlights ?? []);
      let rect: DOMRect | null | undefined = null;
      if (options.match) {
        const range = matchRange(options.match);
        if (range) rect = showSearchMatch(range);
      }
      if (!rect && options.fragment) rect = doc.getElementById(options.fragment)?.getBoundingClientRect();
      if (!rect && options.anchor) rect = rectForAnchor(options.anchor);
      if (rect) {
        reveal(rect);
      } else if (style.paginated) {
        goToPage(Math.round((options.fraction || 0) * (pageCount - 1)));
      } else {
        win.scrollTo(0, (options.fraction || 0) * Math.max(0, scroller().scrollHeight - win.innerHeight));
      }
      ready = true;
      lastAnchor = null;
      return report();
    },

    applySettings(newStyle) {
      style = newStyle;
      render();
      if (ready) relayout();
      else layout();
    },

    setHighlights,

    selection() {
      const range = selectionRange();
      return range
        ? { start: anchorOf(range.startContainer, range.startOffset), end: anchorOf(range.endContainer, range.endOffset), text: range.toString() }
        : null;
    },

    clearSelection() {
      win.getSelection()?.removeAllRanges();
    },

    turn,

    isOnScreen(anchor) {
      const rect = rectForAnchor(anchor);
      if (!rect) return false;
      if (style.paginated) return rect.left >= -1 && rect.left < win.innerWidth - 1;
      return rect.bottom > 0 && rect.top < win.innerHeight;
    },

    detach() {
      listening.abort();
      clearTimeout(selectionTimer);
      clearTimeout(scrollTimer);
      clearTimeout(resizeTimer);
      clearTimeout(wheelTimer);
      baseStyle.remove();
      userStyle.remove();
    },
  };
}
