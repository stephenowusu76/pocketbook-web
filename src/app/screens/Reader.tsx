import { useEffect, useRef, useState } from "preact/hooks";
import { Book } from "../../engine/book";
import { EPUBError } from "../../engine/errors";
import type { Location } from "../../engine/location";
import type { BookRecord } from "../../library/model";
import { ReaderController, type ReaderState } from "../../reader/controller";
import { createBookFrame } from "../../reader/frame";
import { loadSettings, pageStyle, paletteFor, saveSettings, type ReaderSettings } from "../../reader/settings";
import { getBook, getFile, updateBookPosition } from "../../storage/db";
import { BackIcon, ChevronIcon, ContentsIcon, TextSizeIcon } from "../components/Icons";
import { ContentsSheet, SettingsSheet } from "../components/ReaderPanels";
import { libraryStore } from "../libraryStore";
import { routeHref } from "../router";

type Loaded = { record: BookRecord; book: Book };

/** Reading an EPUB: the book's pages, contents, chapter navigation and reading settings. */
export function Reader({ id }: { id: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings);
  const systemDark = useSystemDark();
  const palette = paletteFor(settings.theme, systemDark);

  useEffect(() => {
    let live = true;
    void (async () => {
      const record = await getBook(id);
      if (!record) return live && setProblem("This book isn't in your library any more.");
      if (record.format === "pdf") return live && setProblem("Reading PDFs arrives in a later update.");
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

  return (
    <div class="reader" style={{ "--reader-bg": palette.background, "--reader-text": palette.text, "--reader-link": palette.link }}>
      {loaded ? (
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
  const [state, setState] = useState<ReaderState | null>(null);
  const [panel, setPanel] = useState<"contents" | "settings" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const style = pageStyle(settings, systemDark);

  // The book frame and its controller, once per book.
  useEffect(() => {
    const frame = createBookFrame(record.title);
    frame.className = "reader-frame";
    host.current!.append(frame);
    const saver = new PositionSaver(record.id);
    let live = true;
    let created: ReaderController | null = null;
    void navigator.serviceWorker.ready.then((registration) => {
      if (!live) return;
      created = new ReaderController({
        book,
        bookID: record.id,
        frame,
        scope: registration.scope,
        style,
        start: record.location,
        onChange: setState,
        onLocation: (location, progression) => saver.save(location, progression),
        onBlockedLink: (href) => setNotice(`Links to websites don't open in PocketBook (${hostOf(href)}).`),
      });
      controller.current = created;
      Object.assign(window, { __reader: created }); // for the end-to-end tests
      created.start();
    });
    return () => {
      live = false;
      created?.destroy();
      controller.current = null;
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
      if ((event.target as HTMLElement | null)?.closest?.("input, select, textarea, button, dialog")) return;
      const next = ["ArrowRight", "ArrowDown", "PageDown"].includes(event.key) || (event.key === " " && !event.shiftKey);
      const previous = ["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key) || (event.key === " " && event.shiftKey);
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

  return (
    <>
      <ReaderTopBar title={state?.chapterTitle ?? record.title}>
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

      {state && <ReaderFooter state={state} chapterCount={book.spine.length} controller={controller.current} />}

      {notice && (
        <p class="reader-notice" role="status">
          {notice}
        </p>
      )}

      {panel === "contents" && state && (
        <ContentsSheet
          book={book}
          current={state.location.spineIndex}
          onChoose={(choice) => {
            setPanel(null);
            if ("href" in choice) controller.current?.goToHref(choice.href);
            else controller.current?.go(choice.location);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "settings" && <SettingsSheet settings={settings} onChange={onSettings} onClose={() => setPanel(null)} />}
    </>
  );
}

function ReaderTopBar({ title, children }: { title: string; children?: preact.ComponentChildren }) {
  return (
    <header class="reader-top">
      <a href={routeHref({ name: "library" })} class="reader-button reader-back" aria-label="Library">
        <BackIcon />
        <span>Library</span>
      </a>
      <h1 class="reader-title">{title}</h1>
      <div class="reader-actions">{children}</div>
    </header>
  );
}

function ReaderFooter({ state, chapterCount, controller }: { state: ReaderState; chapterCount: number; controller: ReaderController | null }) {
  const percent = Math.round(state.totalProgression * 100);
  return (
    <footer class="reader-footer">
      <div class="reader-progress" role="progressbar" aria-label="Progress through the book" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${percent}%` }} />
      </div>
      <div class="reader-footer-row">
        <button type="button" class="reader-button" aria-label="Previous chapter" disabled={!state.canGoBack} onClick={() => controller?.previousChapter()}>
          <ChevronIcon flip />
        </button>
        <span class="reader-position" id="reader-position">
          {positionText(state, chapterCount)}
        </span>
        <span class="reader-percent">{percent}%</span>
        <button type="button" class="reader-button" aria-label="Next chapter" disabled={!state.canGoForward} onClick={() => controller?.nextChapter()}>
          <ChevronIcon />
        </button>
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

/** Saves the reading position at most every half second, and on leaving the page. */
class PositionSaver {
  private pending: { location: Location; progression: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<unknown> = Promise.resolve();
  private readonly openedAt = Date.now();
  private readonly onHide = () => void this.flush();

  constructor(private readonly id: string) {
    addEventListener("pagehide", this.onHide);
    document.addEventListener("visibilitychange", this.onHide);
  }

  save(location: Location, progression: number): void {
    this.pending = { location, progression };
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 500);
  }

  /** Writes any unsaved position now. Resolves once everything is saved. */
  flush(): Promise<unknown> {
    clearTimeout(this.timer);
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      this.saving = this.saving.then(() =>
        updateBookPosition(this.id, { location: pending.location, progression: pending.progression, lastOpenedAt: this.openedAt }).catch(
          (error) => console.error("couldn't save the reading position", error),
        ),
      );
    }
    return this.saving;
  }

  /** Stops listening (after the final flush). */
  dispose(): void {
    removeEventListener("pagehide", this.onHide);
    document.removeEventListener("visibilitychange", this.onHide);
  }
}

function hostOf(href: string): string {
  try {
    return new URL(href).host || href;
  } catch {
    return href;
  }
}

function useSystemDark(): boolean {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const onChange = () => setDark(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return dark;
}
