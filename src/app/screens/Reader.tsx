import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Book } from "../../engine/book";
import { EPUBError } from "../../engine/errors";
import type { BookRecord } from "../../library/model";
import {
  bookmarksOnPage,
  canHighlightSelection,
  canRemoveHighlight,
  highlightText,
  readingOrder,
  type Annotation,
} from "../../reader/annotations";
import { ReaderController, type ReaderState } from "../../reader/controller";
import { createBookFrame } from "../../reader/frame";
import { loadSettings, pageStyle, paletteFor, saveSettings, type ReaderSettings } from "../../reader/settings";
import { BookSearcher } from "../../reader/search";
import { deleteAnnotations, getAnnotations, getBook, getFile, putAnnotation } from "../../storage/db";
import { BookmarkIcon, ChevronIcon, ContentsIcon, HighlighterIcon, SearchIcon, TextSizeIcon } from "../components/Icons";
import { hostOf, PositionSaver, ReaderTopBar, useSystemDark } from "../components/ReaderShared";
import { EPUBContents, NavigatorSheet, SettingsSheet, type NavigatorTab, type SearchState } from "../components/ReaderPanels";
import { libraryStore } from "../libraryStore";
import { PDFReader } from "./PDFReader";

type Loaded = { record: BookRecord; book: Book };

/** Reading a book: an EPUB here, a PDF in PDFReader. Both share the theme and settings. */
export function Reader({ id }: { id: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [pdf, setPDF] = useState<BookRecord | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings);
  const systemDark = useSystemDark();
  const palette = paletteFor(settings.theme, systemDark);

  useEffect(() => {
    let live = true;
    void (async () => {
      const record = await getBook(id);
      if (!record) return live && setProblem("This book isn't in your library any more.");
      if (record.format === "pdf") return live && setPDF(record);
      const file = await getFile(id);
      if (!file) return live && setProblem("This book's file is missing from this device.");
      try {
        const book = await Book.open(file);
        if (live) setLoaded({ record, book });
      } catch (error) {
        if (live) setProblem(error instanceof EPUBError ? error.message : "This book couldn't be opened.");
      }
    })();
    return () => {
      live = false;
    };
  }, [id]);

  const onSettings = (next: ReaderSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  return (
    <div class="reader" style={{ "--reader-bg": palette.background, "--reader-text": palette.text, "--reader-link": palette.link }}>
      {pdf ? (
        <PDFReader key={id} record={pdf} settings={settings} systemDark={systemDark} onSettings={onSettings} />
      ) : loaded ? (
        <OpenBook
          key={id}
          loaded={loaded}
          settings={settings}
          systemDark={systemDark}
          onSettings={(next) => {
            setSettings(next);
            saveSettings(next);
          }}
        />
      ) : (
        <>
          <ReaderTopBar title="" />
          <div class="reader-message">{problem && <p role="alert">{problem}</p>}</div>
        </>
      )}
    </div>
  );
}

function OpenBook({
  loaded,
  settings,
  systemDark,
  onSettings,
}: {
  loaded: Loaded;
  settings: ReaderSettings;
  systemDark: boolean;
  onSettings: (settings: ReaderSettings) => void;
}) {
  const { record, book } = loaded;
  const host = useRef<HTMLDivElement>(null);
  const controller = useRef<ReaderController | null>(null);
  const searcher = useRef<BookSearcher | null>(null);
  const [state, setState] = useState<ReaderState | null>(null);
  const [panel, setPanel] = useState<NavigatorTab | "settings" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [search, setSearch] = useState<SearchState>({ query: "", searchedFor: "", results: [], searching: false, error: null });
  const style = pageStyle(settings, systemDark);

  const bookmarks = useMemo(() => annotations.filter((a) => a.kind === "bookmark").sort(readingOrder), [annotations]);
  const highlights = useMemo(() => annotations.filter((a) => a.kind === "highlight").sort(readingOrder), [annotations]);

  // The book frame and its controller, once per book.
  useEffect(() => {
    const frame = createBookFrame(record.title);
    frame.className = "reader-frame";
    host.current!.append(frame);
    const saver = new PositionSaver(record.id);
    let live = true;
    let created: ReaderController | null = null;
    void Promise.all([navigator.serviceWorker.ready, getAnnotations(record.id)]).then(([registration, saved]) => {
      if (!live) return;
      created = new ReaderController({
        book,
        bookID: record.id,
        frame,
        scope: registration.scope,
        style,
        start: record.location,
        onChange: setState,
        onLocation: (location, progression, immediate) => saver.save(location, progression, immediate),
        onBlockedLink: (href) => setNotice(`Links to websites don't open in PocketBook (${hostOf(href)}).`),
      });
      created.setHighlights(saved);
      setAnnotations(saved);
      controller.current = created;
      Object.assign(window, { __reader: created }); // for the end-to-end tests
      created.start();
    });
    searcher.current = new BookSearcher(record.id);
    return () => {
      live = false;
      created?.destroy();
      controller.current = null;
      searcher.current?.dispose();
      searcher.current = null;
      frame.remove();
      saver.dispose();
      void saver.flush().then(() => libraryStore.refresh());
    };
  }, [book, record.id]);

  // New settings re-style the open chapter in place.
  const styleKey = JSON.stringify(style);
  useEffect(() => controller.current?.applyStyle(style), [styleKey]);

  // Arrow keys and space turn pages while the reader (not the book frame) has focus.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (panel || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, select, textarea, dialog")) return;
      // Space belongs to a focused button or link; the arrows always turn pages.
      const space = event.key === " " && !target?.closest?.("button, a");
      const next = ["ArrowRight", "ArrowDown", "PageDown"].includes(event.key) || (space && !event.shiftKey);
      const previous = ["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key) || (space && event.shiftKey);
      if (!next && !previous) return;
      event.preventDefault();
      controller.current?.turn(next ? 1 : -1);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [panel]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  // MARK: Bookmarks and highlights

  const update = async (next: Annotation[]) => {
    setAnnotations(next);
    controller.current?.setHighlights(next);
  };

  const onPage = state ? bookmarksOnPage(bookmarks, state.location.spineIndex, state.visible) : [];

  async function toggleBookmark() {
    if (!state?.visible) return;
    if (onPage.length) {
      await deleteAnnotations(onPage.map((a) => a.id));
      await update(annotations.filter((a) => !onPage.includes(a)));
      return;
    }
    const bookmark: Annotation = {
      id: crypto.randomUUID(),
      bookID: record.id,
      kind: "bookmark",
      createdAt: Date.now(),
      spineIndex: state.location.spineIndex,
      ...(state.visible.start ?? state.location.anchor ? { anchor: state.visible.start ?? state.location.anchor } : {}),
      text: state.visible.snippet,
      chapterTitle: state.chapterTitle,
      progression: state.totalProgression,
    };
    await putAnnotation(bookmark);
    await update([...annotations, bookmark]);
  }

  async function highlightSelection() {
    const selected = controller.current?.selectedText();
    if (!state || !selected) return;
    const text = highlightText(selected.text);
    if (!text) return;
    const highlight: Annotation = {
      id: crypto.randomUUID(),
      bookID: record.id,
      kind: "highlight",
      createdAt: Date.now(),
      spineIndex: state.location.spineIndex,
      anchor: selected.start,
      endAnchor: selected.end,
      text,
      chapterTitle: state.chapterTitle,
      progression: state.totalProgression,
    };
    await putAnnotation(highlight);
    await update([...annotations, highlight]);
    controller.current?.clearSelection();
  }

  /** Removes the highlights the selection touches. */
  async function removeSelectedHighlights() {
    const ids = new Set(state?.selection.highlights ?? []);
    await deleteAnnotations([...ids]);
    await update(annotations.filter((a) => !ids.has(a.id)));
    controller.current?.clearSelection();
  }

  async function deleteAnnotation(annotation: Annotation) {
    await deleteAnnotations([annotation.id]);
    await update(annotations.filter((a) => a.id !== annotation.id));
  }

  // MARK: Search

  async function runSearch() {
    const query = search.query.trim();
    if (!query || !searcher.current) return;
    setSearch((s) => ({ ...s, searchedFor: query, results: [], searching: true, error: null }));
    try {
      const results = await searcher.current.search(query);
      if (results === null) return; // a newer search took over
      setSearch((s) => (s.searchedFor === query ? { ...s, results, searching: false } : s));
    } catch (error) {
      setSearch((s) => ({ ...s, searching: false, error: error instanceof Error ? error.message : String(error) }));
    }
  }

  const selection = state?.selection ?? { active: false, highlights: [] };
  const removing = canRemoveHighlight(selection);

  return (
    <>
      <ReaderTopBar title={state?.chapterTitle ?? record.title}>
        <button
          type="button"
          class="reader-button"
          aria-label={onPage.length ? "Remove bookmark" : "Add bookmark"}
          aria-pressed={onPage.length > 0}
          disabled={!state?.visible}
          onClick={() => void toggleBookmark()}
        >
          <BookmarkIcon filled={onPage.length > 0} />
        </button>
        <button type="button" class="reader-button" aria-label="Contents" onClick={() => setPanel("contents")}>
          <ContentsIcon />
        </button>
        <button type="button" class="reader-button" aria-label="Reading settings" onClick={() => setPanel("settings")}>
          <TextSizeIcon />
        </button>
      </ReaderTopBar>

      <div class="reader-page" ref={host}>
        {state?.error && (
          <div class="reader-message">
            <p role="alert">{state.error}</p>
          </div>
        )}
      </div>

      {state && <ReaderFooter state={state} chapterCount={book.spine.length} />}

      <nav class="reader-toolbar" aria-label="Reading">
        <button
          type="button"
          class="reader-button"
          aria-label="Previous chapter"
          disabled={!state?.canGoBack}
          onClick={() => controller.current?.previousChapter()}
        >
          <ChevronIcon flip />
        </button>
        <button type="button" class="reader-button" aria-label="Search in book" onClick={() => setPanel("search")}>
          <SearchIcon />
        </button>
        <button
          type="button"
          class="reader-button reader-highlight"
          aria-label={removing ? "Remove highlight" : "Highlight"}
          disabled={!removing && !canHighlightSelection(selection)}
          // Keep the book's selection: don't let the button take focus on mouse down.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void (removing ? removeSelectedHighlights() : highlightSelection())}
        >
          <HighlighterIcon />
          <span>{removing ? "Remove Highlight" : "Highlight"}</span>
        </button>
        <button
          type="button"
          class="reader-button"
          aria-label="Next chapter"
          disabled={!state?.canGoForward}
          onClick={() => controller.current?.nextChapter()}
        >
          <ChevronIcon />
        </button>
      </nav>

      {notice && (
        <p class="reader-notice" role="status">
          {notice}
        </p>
      )}

      {panel && panel !== "settings" && state && (
        <NavigatorSheet
          tab={panel}
          onTab={setPanel}
          contents={
            <EPUBContents
              book={book}
              current={state.location.spineIndex}
              onChoose={(choice) => {
                setPanel(null);
                if ("href" in choice) controller.current?.goToHref(choice.href);
                else controller.current?.go(choice.location);
              }}
            />
          }
          bookmarks={bookmarks}
          highlights={highlights}
          search={search}
          chapterTitle={(i) => controller.current?.chapterTitle(i) ?? book.metadata.title}
          onQuery={(query) => setSearch((s) => ({ ...s, query }))}
          onSearch={() => void runSearch()}
          onGoToAnnotation={(annotation) => {
            setPanel(null);
            controller.current?.goToAnnotation(annotation);
          }}
          onDeleteAnnotation={(annotation) => void deleteAnnotation(annotation)}
          onGoToResult={(result) => {
            setPanel(null);
            controller.current?.goToSearchResult(result, search.searchedFor);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "settings" && <SettingsSheet settings={settings} onChange={onSettings} onClose={() => setPanel(null)} />}
    </>
  );
}

function ReaderFooter({ state, chapterCount }: { state: ReaderState; chapterCount: number }) {
  const percent = Math.round(state.totalProgression * 100);
  return (
    <footer class="reader-footer">
      <div class="reader-progress" role="progressbar" aria-label="Progress through the book" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${percent}%` }} />
      </div>
      <div class="reader-footer-row">
        {/* Announced after each turn: a web page can't tell VoiceOver is on to switch to scrolling. */}
        <span class="reader-position" id="reader-position" aria-live="polite">
          {positionText(state, chapterCount)}
        </span>
        <span class="reader-percent">{percent}%</span>
      </div>
    </footer>
  );
}

function positionText(state: ReaderState, chapterCount: number): string {
  const chapter = `Chapter ${state.location.spineIndex + 1} of ${chapterCount}`;
  if (!state.page) return chapter;
  const left = state.page.count - state.page.index - 1;
  const remaining = left === 0 ? "last page in chapter" : left === 1 ? "1 page left in chapter" : `${left} pages left in chapter`;
  return `Page ${state.page.index + 1} of ${state.page.count} · ${remaining}`;
}

