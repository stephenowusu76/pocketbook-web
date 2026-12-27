import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { makeLocation } from "../../engine/location";
import { searchPattern, searchText, type SearchResult } from "../../engine/search";
import type { BookRecord } from "../../library/model";
import {
  collapsed,
  flattenOutline,
  highlightSpan,
  overlaps,
  pageHeading,
  PDFAnchor,
  pdfProgression,
  sectionTitle,
  type OutlineNode,
  type PDFTextRange,
} from "../../pdf/model";
import { openPDF, type OpenPDF } from "../../pdf/pdfjs";
import { PDFView, type Zoom } from "../../pdf/view";
import "../../pdf/view.css";
import { readingOrder, type Annotation } from "../../reader/annotations";
import { paletteFor, PALETTES, THEMES, type ReaderSettings } from "../../reader/settings";
import { SEARCH_LIMIT } from "../../reader/search";
import { deleteAnnotations, getAnnotations, getBook, getFile, putAnnotation, putBook } from "../../storage/db";
import { Dialog } from "../components/Dialog";
import { BookmarkIcon, ChevronIcon, ContentsIcon, HighlighterIcon, SearchIcon, TextSizeIcon } from "../components/Icons";
import { PasswordDialog, type PasswordRequest } from "../components/LibraryDialogs";
import { NavigatorSheet, type NavigatorTab, type SearchState } from "../components/ReaderPanels";
import { PositionSaver, ReaderTopBar } from "../components/ReaderShared";
import { libraryStore } from "../libraryStore";

type Opened = { record: BookRecord; pdf: OpenPDF };

/** Reading a PDF: opening it (asking for its password if it has one), then the reader. */
export function PDFReader({
  record: initial,
  settings,
  systemDark,
  onSettings,
}: {
  record: BookRecord;
  settings: ReaderSettings;
  systemDark: boolean;
  onSettings: (settings: ReaderSettings) => void;
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [password, setPassword] = useState<PasswordRequest | null>(null);

  useEffect(() => {
    let live = true;
    let open: OpenPDF | null = null;
    void (async () => {
      const file = await getFile(initial.id);
      if (!file) return live && setProblem("This book's file is missing from this device.");
      let record = initial;
      let attempt = record.pdfPassword;
      let retry = false;
      for (;;) {
        try {
          open = await openPDF(file, attempt);
          break;
        } catch (error) {
          const e = error as { name?: string; code?: number };
          if (e?.name !== "PasswordException") return live && setProblem("This PDF couldn't be opened. It may be damaged.");
          // A remembered password that no longer works is asked for again.
          const answer = await new Promise<{ password: string; remember: boolean } | null>((resolve) =>
            setPassword({ name: record.title, retry: retry || (e.code === 2 && attempt !== undefined), resolve }),
          );
          setPassword(null);
          if (!answer) {
            location.hash = "#/";
            return;
          }
          retry = true;
          attempt = answer.password;
          if (answer.remember) record = { ...record, pdfPassword: answer.password };
          else if (record.pdfPassword) record = { ...record, pdfPassword: undefined };
        }
      }
      if (!live) return void open?.close();
      if (record !== initial) {
        // The password was just remembered (or a stale one forgotten): keep that with the book.
        const current = (await getBook(record.id)) ?? record;
        const { pdfPassword: _drop, ...rest } = current;
        await putBook(record.pdfPassword ? { ...rest, pdfPassword: record.pdfPassword } : rest);
      }
      setOpened({ record, pdf: open! });
    })();
    return () => {
      live = false;
      void open?.close();
    };
  }, [initial.id]);

  if (opened) return <OpenPDFBook key={opened.record.id} opened={opened} settings={settings} systemDark={systemDark} onSettings={onSettings} />;
  return (
    <>
      <ReaderTopBar title={initial.title} />
      <div class="reader-message">{problem && <p role="alert">{problem}</p>}</div>
      {password && <PasswordDialog key={`${password.retry}`} request={password} action="open" />}
    </>
  );
}

function OpenPDFBook({
  opened,
  settings,
  systemDark,
  onSettings,
}: {
  opened: Opened;
  settings: ReaderSettings;
  systemDark: boolean;
  onSettings: (settings: ReaderSettings) => void;
}) {
  const { record, pdf } = opened;
  const pageCount = pdf.document.numPages;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<PDFView | null>(null);
  const searchRun = useRef(0);
  const lastSelection = useRef<{ ranges: PDFTextRange[]; text: string; at: number } | null>(null);
  const [position, setPosition] = useState({ page: Math.min(record.location?.spineIndex ?? 0, pageCount - 1), within: record.location?.progression ?? 0 });
  const [selection, setSelection] = useState<{ ranges: PDFTextRange[]; text: string }>({ ranges: [], text: "" });
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [panel, setPanel] = useState<NavigatorTab | "settings" | "page" | null>(null);
  const [webLink, setWebLink] = useState<string | null>(null);
  const [slider, setSlider] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [search, setSearch] = useState<SearchState>({ query: "", searchedFor: "", results: [], searching: false, error: null });

  const dark = paletteFor(settings.theme, systemDark) === PALETTES.dark;
  const invert = settings.invertPDFPages && dark;
  const sections = useMemo(() => flattenOutline(outline), [outline]);
  const bookmarks = useMemo(() => annotations.filter((a) => a.kind === "bookmark").sort(readingOrder), [annotations]);
  const highlights = useMemo(() => annotations.filter((a) => a.kind === "highlight").sort(readingOrder), [annotations]);
  const spans = useMemo(() => highlights.map(highlightSpan).filter((s) => s !== null), [highlights]);

  // The page view, once.
  useEffect(() => {
    const saver = new PositionSaver(record.id);
    const created = new PDFView(
      pdf.document,
      host.current!,
      { layout: settings.pdfLayout, invert, page: position.page, within: position.within },
      {
        move: (page, within, immediate) => {
          setPosition({ page, within });
          saver.save(makeLocation(page, within), pdfProgression(page, within, pageCount), immediate);
        },
        selection: (s) => {
          setSelection(s);
          if (s.ranges.length) lastSelection.current = { ...s, at: Date.now() };
        },
        webLink: setWebLink,
      },
    );
    view.current = created;
    Object.assign(window, { __pdf: created }); // for the end-to-end tests
    void created.start();
    void created.outline().then(setOutline);
    void getAnnotations(record.id).then(setAnnotations);
    return () => {
      created.destroy();
      view.current = null;
      saver.dispose();
      void saver.flush().then(() => libraryStore.refresh());
    };
  }, [pdf, record.id]);

  useEffect(() => view.current?.setLayout(settings.pdfLayout), [settings.pdfLayout]);
  useEffect(() => view.current?.setInvert(invert), [invert]);
  useEffect(() => view.current?.setHighlights(spans), [spans]);

  // Arrow keys and space turn pages while nothing else wants them.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (panel || webLink || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, select, textarea, dialog")) return;
      const space = event.key === " " && !target?.closest?.("button, a");
      const next = ["ArrowRight", "ArrowDown", "PageDown"].includes(event.key) || (space && !event.shiftKey);
      const previous = ["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key) || (space && event.shiftKey);
      if (!next && !previous) return;
      event.preventDefault();
      view.current?.turn(next ? 1 : -1);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [panel, webLink]);

  const heading = (page: number) => pageHeading(sections, page);

  // MARK: Bookmarks and highlights

  const update = (next: Annotation[]) => setAnnotations(next);
  const pageBookmarks = bookmarks.filter((b) => b.spineIndex === position.page);

  async function toggleBookmark() {
    if (pageBookmarks.length) {
      await deleteAnnotations(pageBookmarks.map((b) => b.id));
      return update(annotations.filter((a) => !pageBookmarks.includes(a)));
    }
    const text = (await view.current?.pageText(position.page))?.text ?? "";
    const bookmark: Annotation = {
      id: crypto.randomUUID(),
      bookID: record.id,
      kind: "bookmark",
      createdAt: Date.now(),
      spineIndex: position.page,
      text: collapsed(text).slice(0, 160),
      chapterTitle: heading(position.page),
      progression: pdfProgression(position.page, 0, pageCount),
    };
    await putAnnotation(bookmark);
    update([...annotations, bookmark]);
  }

  const currentSelection = () => {
    if (selection.ranges.length) return selection;
    const last = lastSelection.current;
    return last && Date.now() - last.at < 2000 ? last : null;
  };
  const touching = spans.filter((s) => overlaps(s, selection.ranges)).map((s) => s.id);
  const removing = touching.length > 0;
  const canHighlight = selection.ranges.length > 0 && !removing;

  async function highlightSelection() {
    const selected = currentSelection();
    if (!selected?.ranges.length) return;
    const ranges = [...selected.ranges].sort((a, b) => a.page - b.page || a.start - b.start);
    const first = ranges[0];
    const last = ranges[ranges.length - 1];
    const text = collapsed(selected.text).slice(0, 2000);
    if (!text) return;
    const highlight: Annotation = {
      id: crypto.randomUUID(),
      bookID: record.id,
      kind: "highlight",
      createdAt: Date.now(),
      spineIndex: first.page,
      anchor: PDFAnchor.start(first.start),
      endAnchor: PDFAnchor.end(last.page, last.end),
      text,
      chapterTitle: heading(first.page),
      progression: pdfProgression(first.page, 0, pageCount),
    };
    await putAnnotation(highlight);
    update([...annotations, highlight]);
    view.current?.clearSelection();
    lastSelection.current = null;
  }

  async function removeSelectedHighlights() {
    const ids = new Set(touching);
    await deleteAnnotations([...ids]);
    update(annotations.filter((a) => !ids.has(a.id)));
    view.current?.clearSelection();
    lastSelection.current = null;
  }

  function goToAnnotation(annotation: Annotation) {
    const span = highlightSpan(annotation);
    if (span) {
      const end = span.startPage === span.endPage ? span.endCharacter : span.startCharacter + 1;
      void view.current?.showText({ page: span.startPage, start: span.startCharacter, end }, false);
    } else view.current?.go(annotation.spineIndex);
  }

  // MARK: Search (same matching as EPUBs, over each page's text)

  async function runSearch() {
    const query = search.query.trim();
    const pattern = searchPattern(query);
    if (!pattern || !view.current) return;
    const run = ++searchRun.current;
    setSearch((s) => ({ ...s, searchedFor: query, results: [], searching: true, error: null }));
    const results: SearchResult[] = [];
    try {
      for (let page = 0; page < pageCount && results.length < SEARCH_LIMIT; page++) {
        if (run !== searchRun.current || !view.current) return; // a newer search took over
        const { text } = await view.current.pageText(page);
        results.push(...searchText(pattern, text, page, SEARCH_LIMIT - results.length, () => pdfProgression(page, 0, pageCount)));
      }
      if (run === searchRun.current) setSearch((s) => ({ ...s, results, searching: false }));
    } catch (error) {
      if (run === searchRun.current) setSearch((s) => ({ ...s, searching: false, error: error instanceof Error ? error.message : String(error) }));
    }
  }

  // MARK: Zoom

  function zoomBy(step: Zoom) {
    view.current?.setZoom(step);
    setZoom(view.current?.zoomLevel ?? 1);
  }

  const shownPage = slider ?? position.page;
  const percent = Math.round(pdfProgression(position.page, position.within, pageCount) * 100);
  const section = sectionTitle(sections, position.page);

  return (
    <>
      <ReaderTopBar title={section ?? record.title}>
        <button
          type="button"
          class="reader-button"
          aria-label={pageBookmarks.length ? "Remove bookmark" : "Add bookmark"}
          aria-pressed={pageBookmarks.length > 0}
          onClick={() => void toggleBookmark()}
        >
          <BookmarkIcon filled={pageBookmarks.length > 0} />
        </button>
        <button type="button" class="reader-button" aria-label="Contents" onClick={() => setPanel("contents")}>
          <ContentsIcon />
        </button>
        <button type="button" class="reader-button" aria-label="Reading settings" onClick={() => setPanel("settings")}>
          <TextSizeIcon />
        </button>
      </ReaderTopBar>

      <div class="reader-page pdf-host" ref={host} />

      <footer class="reader-footer">
        {pageCount > 1 && (
          <input
            type="range"
            class="pdf-slider"
            min={0}
            max={pageCount - 1}
            step={1}
            value={shownPage}
            aria-label="Page"
            aria-valuetext={`Page ${shownPage + 1} of ${pageCount}`}
            onInput={(e) => setSlider(Number((e.currentTarget as HTMLInputElement).value))}
            onChange={(e) => {
              setSlider(null);
              view.current?.go(Number((e.currentTarget as HTMLInputElement).value));
            }}
          />
        )}
        <div class="reader-footer-row">
          <button type="button" class="reader-position pdf-page-button" id="reader-position" aria-live="polite" onClick={() => setPanel("page")}>
            Page {shownPage + 1} of {pageCount}
          </button>
          <span class="reader-percent">{percent}%</span>
        </div>
      </footer>

      <nav class="reader-toolbar" aria-label="Reading">
        <button type="button" class="reader-button" aria-label="Previous page" disabled={position.page === 0} onClick={() => view.current?.turn(-1)}>
          <ChevronIcon flip />
        </button>
        <button type="button" class="reader-button" aria-label="Search in book" onClick={() => setPanel("search")}>
          <SearchIcon />
        </button>
        <button
          type="button"
          class="reader-button reader-highlight"
          aria-label={removing ? "Remove highlight" : "Highlight"}
          disabled={!removing && !canHighlight}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void (removing ? removeSelectedHighlights() : highlightSelection())}
        >
          <HighlighterIcon />
          <span>{removing ? "Remove Highlight" : "Highlight"}</span>
        </button>
        <button type="button" class="reader-button" aria-label="Next page" disabled={position.page >= pageCount - 1} onClick={() => view.current?.turn(1)}>
          <ChevronIcon />
        </button>
      </nav>

      {panel && panel !== "settings" && panel !== "page" && (
        <NavigatorSheet
          tab={panel}
          onTab={setPanel}
          contents={
            <PDFContents
              outline={outline}
              pageCount={pageCount}
              current={position.page}
              view={view.current}
              onChoose={(page) => {
                setPanel(null);
                view.current?.go(page);
              }}
            />
          }
          bookmarks={bookmarks}
          highlights={highlights}
          search={search}
          chapterTitle={heading}
          onQuery={(query) => setSearch((s) => ({ ...s, query }))}
          onSearch={() => void runSearch()}
          onGoToAnnotation={(annotation) => {
            setPanel(null);
            goToAnnotation(annotation);
          }}
          onDeleteAnnotation={(annotation) => {
            void deleteAnnotations([annotation.id]).then(() => update(annotations.filter((a) => a.id !== annotation.id)));
          }}
          onGoToResult={(result) => {
            setPanel(null);
            void view.current?.showText({ page: result.spineIndex, start: result.offset, end: result.offset + result.length }, true);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "settings" && (
        <PDFSettingsSheet settings={settings} dark={dark} zoom={zoom} onZoom={zoomBy} onChange={onSettings} onClose={() => setPanel(null)} />
      )}
      {panel === "page" && (
        <GoToPage
          pageCount={pageCount}
          onGo={(page) => {
            setPanel(null);
            view.current?.go(page);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {webLink && <WebLinkDialog url={webLink} onClose={() => setWebLink(null)} />}
    </>
  );
}

/** The PDF's outline, or a grid of its pages if it has none. */
function PDFContents({
  outline,
  pageCount,
  current,
  view,
  onChoose,
}: {
  outline: OutlineNode[];
  pageCount: number;
  current: number;
  view: PDFView | null;
  onChoose: (page: number) => void;
}) {
  if (outline.length) return <OutlineList nodes={outline} current={current} onChoose={onChoose} />;
  return (
    <ol class="thumbnails" aria-label="Pages">
      {Array.from({ length: pageCount }, (_, page) => (
        <li key={page}>
          <button type="button" class="thumbnail" aria-current={page === current ? "page" : undefined} onClick={() => onChoose(page)}>
            <Thumbnail view={view} page={page} />
            <span>{page + 1}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function OutlineList({ nodes, current, onChoose }: { nodes: OutlineNode[]; current: number; onChoose: (page: number) => void }) {
  return (
    <ol class="toc">
      {nodes.map((node, index) => (
        <li key={index}>
          {node.page !== null ? (
            <button type="button" class="toc-entry outline-entry" onClick={() => onChoose(node.page!)}>
              <span>{node.title}</span>
              <span class="outline-page">{node.page + 1}</span>
            </button>
          ) : (
            <span class="toc-heading">{node.title}</span>
          )}
          {node.children.length > 0 && <OutlineList nodes={node.children} current={current} onChoose={onChoose} />}
        </li>
      ))}
    </ol>
  );
}

/** A page's thumbnail, drawn once it scrolls into view. */
function Thumbnail({ view, page }: { view: PDFView | null; page: number }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = box.current;
    if (!element || !view) return;
    let drawn = false;
    const observer = new IntersectionObserver((entries) => {
      if (drawn || !entries.some((e) => e.isIntersecting)) return;
      drawn = true;
      observer.disconnect();
      void view.thumbnail(page, 88).then((canvas) => element.replaceChildren(canvas), () => {});
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [view, page]);
  return <span class="thumbnail-image" ref={box} />;
}

function GoToPage({ pageCount, onGo, onClose }: { pageCount: number; onGo: (page: number) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const number = Number(text.trim());
  const valid = Number.isInteger(number) && number >= 1 && number <= pageCount;
  return (
    <Dialog title="Go to Page" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) onGo(number - 1);
        }}
      >
        <p>Enter a page number from 1 to {pageCount}.</p>
        <label class="field">
          <span class="visually-hidden">Page</span>
          <input type="number" inputMode="numeric" min={1} max={pageCount} placeholder="Page" autofocus value={text} onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <div class="dialog-actions">
          <button type="button" class="button button-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" class="button" disabled={!valid}>
            Go
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A web link in the PDF was tapped: it's shown, never opened. */
function WebLinkDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog title="Web Links Don't Open" onClose={onClose}>
      <p>PocketBook stays offline, so it doesn't follow links to the web. This one goes to:</p>
      <p class="weblink-url">{url}</p>
      <div class="dialog-actions">
        <button
          type="button"
          class="button button-secondary"
          onClick={() =>
            void navigator.clipboard?.writeText(url).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? "Copied" : "Copy Link"}
        </button>
        <button type="button" class="button" onClick={onClose} autofocus>
          OK
        </button>
      </div>
    </Dialog>
  );
}

/** Theme, layout, Dark Pages and zoom for PDFs (fonts and spacing don't apply to fixed pages). */
function PDFSettingsSheet({
  settings,
  dark,
  zoom,
  onZoom,
  onChange,
  onClose,
}: {
  settings: ReaderSettings;
  dark: boolean;
  zoom: number;
  onZoom: (zoom: Zoom) => void;
  onChange: (settings: ReaderSettings) => void;
  onClose: () => void;
}) {
  return (
    <Dialog title="Reading Settings" onClose={onClose} class="sheet settings-sheet">
      <fieldset class="themes">
        <legend class="visually-hidden">Theme</legend>
        {THEMES.map(({ value, title }) => (
          <label class="theme">
            <input type="radio" name="theme" value={value} checked={settings.theme === value} onChange={() => onChange({ ...settings, theme: value })} />
            <span
              class={`swatch swatch-${value}`}
              style={value === "system" ? undefined : { background: PALETTES[value].background, color: PALETTES[value].text }}
              aria-hidden="true"
            >
              Aa
            </span>
            <span>{title}</span>
          </label>
        ))}
      </fieldset>

      <div class="text-size">
        <button type="button" class="button button-secondary" aria-label="Zoom out" onClick={() => onZoom("out")}>
          −
        </button>
        <button type="button" class="button button-secondary zoom-fit" aria-label={`Zoom to fit, now ${Math.round(zoom * 100)}%`} onClick={() => onZoom("fit")}>
          {Math.round(zoom * 100)}%
        </button>
        <button type="button" class="button button-secondary" aria-label="Zoom in" onClick={() => onZoom("in")}>
          +
        </button>
      </div>

      <fieldset class="setting segmented">
        <legend>Layout</legend>
        <div class="segments">
          {(
            [
              ["paged", "Pages"],
              ["scroll", "Scroll"],
            ] as const
          ).map(([value, title]) => (
            <label class="segment">
              <input type="radio" name="pdfLayout" value={value} checked={settings.pdfLayout === value} onChange={() => onChange({ ...settings, pdfLayout: value })} />
              <span>{title}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label class="checkbox">
        <input type="checkbox" checked={settings.invertPDFPages} onChange={(e) => onChange({ ...settings, invertPDFPages: (e.currentTarget as HTMLInputElement).checked })} />
        <span>Dark Pages</span>
      </label>
      <p class="dialog-note">
        {dark
          ? "Inverts the pages' colours, photos included, so they match the dark theme."
          : "Applies with the Dark theme (or Auto, when the system is dark): inverts the pages' colours, photos included."}
      </p>

      <div class="dialog-actions">
        <button type="button" class="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
