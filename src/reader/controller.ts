// One open EPUB: where the reader is, and the book frame that shows it. Port of the native app's
// ReaderModel.swift and the model side of EPUBWebView.swift.
//
// Page turns and scrolling inside a chapter are reported by the page script and only update the
// location. Deliberate jumps (contents, next/previous chapter, links, chapter edges) go through
// `go`, which loads or restores the chapter.

import type { Book } from "../engine/book";
import type { SearchResult } from "../engine/search";
import { bookFileURL, BOOK_PATH } from "../engine/bookServer";
import type { Href } from "../engine/href";
import { makeLocation, type Location } from "../engine/location";
import { flattenTOC } from "../engine/model";
import { loadInFrame } from "./frame";
import { chapterHighlights, type Annotation, type SelectionState, type VisibleText } from "./annotations";
import { attachPage, type Progress, type ReaderPage, type SearchMatch } from "./page";
import type { PageStyle } from "./settings";

export interface ReaderState {
  location: Location;
  /** Current page and page count within the chapter, in page mode once it's laid out. */
  page: { index: number; count: number } | null;
  /** What's on screen (for bookmarks), once the chapter is laid out. */
  visible: VisibleText | null;
  /** The text selection, as the page last reported it. */
  selection: SelectionState;
  chapterTitle: string;
  /** Progress through the whole book, 0…1. */
  totalProgression: number;
  canGoBack: boolean;
  canGoForward: boolean;
  /** A chapter couldn't be shown. */
  error: string | null;
}

export interface ReaderControllerOptions {
  book: Book;
  bookID: string;
  frame: HTMLIFrameElement;
  /** The service worker's scope: book files are served under it. */
  scope: string;
  style: PageStyle;
  start?: Location;
  onChange(state: ReaderState): void;
  /** The location changed: save it. `immediate` for deliberate jumps (contents, links,
   *  bookmarks, search results, chapters), which shouldn't wait; page turns can. */
  onLocation(location: Location, totalProgression: number, immediate: boolean): void;
  /** A link to a web address was tapped (and not followed). */
  onBlockedLink?(href: string): void;
}

export class ReaderController {
  private location: Location;
  private page: ReaderPage | null = null;
  private loadedSpineIndex: number | null = null;
  private loadToken = 0;
  private pageInfo: { index: number; count: number } | null = null;
  private visible: VisibleText | null = null;
  private selection: SelectionState = { active: false, highlights: [] };
  /** The last non-empty selection and when it was made: tapping a button outside the book frame
   *  can clear the selection (iOS) just before the button asks for it. */
  private lastSelection: { start: string; end: string; text: string; at: number } | null = null;
  private highlights: readonly Annotation[] = [];
  private error: string | null = null;
  private style: PageStyle;
  private destroyed = false;
  private readonly bookBase: string;

  constructor(private readonly options: ReaderControllerOptions) {
    const { book, start } = options;
    const firstLinear = Math.max(0, book.spine.findIndex((item) => item.isLinear));
    this.location = start && start.spineIndex < book.spine.length ? start : makeLocation(firstLinear);
    this.style = options.style;
    this.bookBase = new URL(`${BOOK_PATH}${encodeURIComponent(options.bookID)}/`, options.scope).href;
  }

  /** Shows the starting location. */
  start(): void {
    void this.show(this.location);
    this.emit();
  }

  destroy(): void {
    this.destroyed = true;
    this.loadToken++;
    this.page?.detach();
    this.page = null;
  }

  // MARK: - Derived state

  get state(): ReaderState {
    const { book } = this.options;
    return {
      location: this.location,
      page: this.pageInfo,
      visible: this.visible,
      selection: this.selection,
      chapterTitle: this.chapterTitle(this.location.spineIndex),
      totalProgression: book.totalProgression(this.location),
      canGoBack: this.location.spineIndex > 0,
      canGoForward: this.location.spineIndex < book.spine.length - 1,
      error: this.error,
    };
  }

  /** Title of the TOC entry for a spine item, or the book's title if there isn't one. */
  chapterTitle(index: number): string {
    const { book } = this.options;
    const path = book.spine[index]?.path;
    return flattenTOC(book.toc).find((entry) => entry.href?.path === path)?.title ?? book.metadata.title;
  }

  // MARK: - Navigation

  go(location: Location, match?: SearchMatch): void {
    const clamped = makeLocation(
      Math.min(location.spineIndex, this.options.book.spine.length - 1),
      location.progression,
      location.fragment,
      location.anchor,
    );
    if (clamped.spineIndex !== this.location.spineIndex) {
      this.pageInfo = null;
      this.visible = null;
      this.selection = { active: false, highlights: [] };
      this.lastSelection = null;
    }
    this.location = clamped;
    this.save(true);
    this.emit();
    void this.show(clamped, match);
  }

  /** Follows a TOC entry or in-book link. Ignores targets that aren't in the reading order. */
  goToHref(href: Href): void {
    const target = this.options.book.locationOf(href);
    if (target) this.go(target);
  }

  nextChapter(): void {
    if (this.state.canGoForward) this.go(makeLocation(this.location.spineIndex + 1));
  }

  /** The start of the previous chapter, or its last page when paging backward past this one's start. */
  previousChapter(toEnd = false): void {
    if (this.state.canGoBack) this.go(makeLocation(this.location.spineIndex - 1, toEnd ? 1 : 0));
  }

  turn(delta: number): void {
    this.page?.turn(delta);
  }

  /** Goes to a bookmark or highlight. */
  goToAnnotation(annotation: Annotation): void {
    this.go(makeLocation(annotation.spineIndex, 0, undefined, annotation.anchor));
  }

  /** Goes to a search result, marking the match on the page. */
  goToSearchResult(result: SearchResult, query: string): void {
    this.go(makeLocation(result.spineIndex, result.progression), {
      offset: result.offset,
      length: result.length,
      occurrence: result.occurrence,
      query,
    });
  }

  // MARK: - Highlights and the selection

  /** The book's highlights; the chapter on screen redraws its own. */
  setHighlights(highlights: readonly Annotation[]): void {
    this.highlights = highlights;
    if (this.page && this.loadedSpineIndex !== null) this.page.setHighlights(chapterHighlights(highlights, this.loadedSpineIndex));
  }

  /** The selected text as anchors, or the selection made just before (see `lastSelection`). */
  selectedText(): { start: string; end: string; text: string } | null {
    const current = this.page?.selection() ?? null;
    if (current && current.text.trim()) return current;
    const last = this.lastSelection;
    return last && Date.now() - last.at < 2000 ? last : null;
  }

  clearSelection(): void {
    this.page?.clearSelection();
    this.lastSelection = null;
    this.selection = { active: false, highlights: [] };
    this.emit();
  }

  /** New theme, font or layout: re-styles the open chapter in place, keeping the reader's place. */
  applyStyle(style: PageStyle): void {
    this.style = style;
    this.page?.applySettings(style);
  }

  /** For tests: is this anchor on the current screen? */
  isOnScreen(anchor: string): boolean {
    return this.page?.isOnScreen(anchor) ?? false;
  }

  // MARK: - The frame

  private async show(location: Location, match?: SearchMatch): Promise<void> {
    const { book, bookID, frame, scope } = this.options;
    const restore = {
      fraction: location.progression,
      fragment: location.fragment,
      anchor: location.anchor,
      style: this.style,
      match,
      highlights: chapterHighlights(this.highlights, location.spineIndex),
    };

    // Same chapter: just move within it. The page stays, and so do its reports.
    if (this.page && this.loadedSpineIndex === location.spineIndex) {
      this.didMove(location.spineIndex, this.page.restore(restore));
      return;
    }

    // A new chapter: anything the outgoing page (or an unfinished load) reports from now on is
    // ignored.
    const token = ++this.loadToken;

    this.page?.detach();
    this.page = null;
    this.loadedSpineIndex = location.spineIndex;
    this.error = null;
    // Hidden until the position is restored, so the chapter's first page doesn't flash.
    frame.style.visibility = "hidden";
    let doc: Document;
    try {
      doc = await loadInFrame(frame, bookFileURL(scope, bookID, book.spine[location.spineIndex].path));
    } catch (error) {
      if (token !== this.loadToken) return;
      this.error = `This part of the book couldn't be shown. ${error instanceof Error ? error.message : ""}`.trim();
      frame.style.visibility = "";
      this.emit();
      return;
    }
    if (token !== this.loadToken || this.destroyed) return;
    // Book fonts change the layout once they load; wait briefly for them.
    await Promise.race([doc.fonts?.ready, new Promise((resolve) => setTimeout(resolve, 1000))]);
    if (token !== this.loadToken || this.destroyed) return;

    const spineIndex = location.spineIndex;
    this.page = attachPage(frame, this.style, {
      // Ignore a chapter that's being replaced.
      progress: (progress) => token === this.loadToken && this.didMove(spineIndex, progress),
      edge: (direction) => {
        if (token !== this.loadToken) return;
        if (direction === "next") this.nextChapter();
        else this.previousChapter(true);
      },
      selection: (selection) => {
        if (token !== this.loadToken) return;
        this.selection = selection;
        if (selection.active) {
          const selected = this.page?.selection();
          if (selected?.text.trim()) this.lastSelection = { ...selected, at: Date.now() };
        }
        this.emit();
      },
    });
    doc.addEventListener("click", (event) => this.onClick(event, spineIndex), true);
    this.didMove(spineIndex, this.page.restore(restore));
    frame.style.visibility = "";
  }

  /** Links never navigate the frame: in-book links go through the reader; web links are blocked. */
  private onClick(event: MouseEvent, spineIndex: number): void {
    const link = (event.target as Element | null)?.closest?.("a[href], area[href]") as HTMLAnchorElement | null;
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    const href = link.href;
    if (!href.startsWith(this.bookBase)) {
      if (!href.startsWith("javascript:")) this.options.onBlockedLink?.(href);
      return;
    }
    const url = new URL(href);
    let path: string;
    try {
      path = url.href.slice(this.bookBase.length).split(/[?#]/)[0].split("/").map(decodeURIComponent).join("/");
    } catch {
      return;
    }
    const fragment = url.hash ? decodeURIComponent(url.hash.slice(1)) : undefined;
    const { book } = this.options;
    if (path === book.spine[spineIndex].path) {
      if (fragment) this.go(makeLocation(spineIndex, 0, fragment));
      return;
    }
    this.goToHref({ path, ...(fragment ? { fragment } : {}) });
  }

  private didMove(spineIndex: number, progress: Progress | undefined): void {
    if (!progress || spineIndex !== this.location.spineIndex) return;
    this.location = makeLocation(spineIndex, progress.progression, undefined, progress.anchor || undefined);
    this.pageInfo = progress.page >= 0 && progress.pageCount > 0 ? { index: progress.page, count: progress.pageCount } : null;
    this.visible = { start: progress.anchor || undefined, end: progress.endAnchor || undefined, snippet: progress.snippet };
    this.save();
    this.emit();
  }

  private save(immediate = false): void {
    this.options.onLocation(this.location, this.options.book.totalProgression(this.location), immediate);
  }

  private emit(): void {
    if (!this.destroyed) this.options.onChange(this.state);
  }
}
