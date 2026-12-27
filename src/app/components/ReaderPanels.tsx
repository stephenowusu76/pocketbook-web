import type { ComponentChildren } from "preact";
import type { Book } from "../../engine/book";
import type { SearchResult } from "../../engine/search";
import type { Annotation } from "../../reader/annotations";
import { SEARCH_LIMIT } from "../../reader/search";
import type { Href } from "../../engine/href";
import { makeLocation, type Location } from "../../engine/location";
import type { TOCEntry } from "../../engine/model";
import {
  canDecreaseFontSize,
  canIncreaseFontSize,
  decreaseFontSize,
  DEFAULT_SETTINGS,
  FONTS,
  increaseFontSize,
  LAYOUTS,
  MARGINS,
  PALETTES,
  SPACINGS,
  THEMES,
  type ReaderSettings,
} from "../../reader/settings";
import { Dialog } from "./Dialog";
import { TrashIcon } from "./Icons";

export type ContentsChoice = { href: Href } | { location: Location };

export type NavigatorTab = "contents" | "bookmarks" | "highlights" | "search";

const TABS: { tab: NavigatorTab; label: string }[] = [
  { tab: "contents", label: "Contents" },
  { tab: "bookmarks", label: "Bookmarks" },
  { tab: "highlights", label: "Highlights" },
  { tab: "search", label: "Search" },
];

export interface SearchState {
  query: string;
  /** The query the results are for. */
  searchedFor: string;
  results: SearchResult[];
  searching: boolean;
  error: string | null;
}

/** Contents, bookmarks, highlights and search: the native app's Contents sheet. */
export function NavigatorSheet({
  tab,
  onTab,
  contents,
  bookmarks,
  highlights,
  search,
  chapterTitle,
  onQuery,
  onSearch,
  onGoToAnnotation,
  onDeleteAnnotation,
  onGoToResult,
  onClose,
}: {
  tab: NavigatorTab;
  onTab: (tab: NavigatorTab) => void;
  /** The Contents tab: an EPUB's table of contents, or a PDF's outline or pages. */
  contents: ComponentChildren;
  bookmarks: readonly Annotation[];
  highlights: readonly Annotation[];
  search: SearchState;
  /** Heading for a group of search results: a chapter title, or "Page 3 · Section". */
  chapterTitle: (spineIndex: number) => string;
  onQuery: (query: string) => void;
  onSearch: () => void;
  onGoToAnnotation: (annotation: Annotation) => void;
  onDeleteAnnotation: (annotation: Annotation) => void;
  onGoToResult: (result: SearchResult) => void;
  onClose: () => void;
}) {
  const title = TABS.find((t) => t.tab === tab)!.label;
  return (
    <Dialog title={title} onClose={onClose} class="sheet navigator-sheet">
      <div class="tabs" role="tablist" aria-label="Show">
        {TABS.map(({ tab: t, label }) => (
          <button
            type="button"
            role="tab"
            id={`tab-${t}`}
            aria-selected={tab === t}
            aria-controls="navigator-panel"
            class="tab-button"
            onClick={() => onTab(t)}
          >
            {label}
          </button>
        ))}
      </div>
      <div class="navigator-panel" role="tabpanel" id="navigator-panel" aria-labelledby={`tab-${tab}`}>
        {tab === "contents" && contents}
        {tab === "bookmarks" && (
          <AnnotationList
            items={bookmarks}
            empty={["No Bookmarks", "Bookmark a page with the bookmark button at the top."]}
            onGo={onGoToAnnotation}
            onDelete={onDeleteAnnotation}
          />
        )}
        {tab === "highlights" && (
          <AnnotationList
            items={highlights}
            empty={["No Highlights", "Select some text, then tap Highlight at the bottom."]}
            onGo={onGoToAnnotation}
            onDelete={onDeleteAnnotation}
          />
        )}
        {tab === "search" && (
          <SearchPanel search={search} chapterTitle={chapterTitle} onQuery={onQuery} onSearch={onSearch} onGo={onGoToResult} />
        )}
      </div>
      <div class="dialog-actions">
        <button type="button" class="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

/** An EPUB's table of contents (nested), or its reading order if it has none. */
export function EPUBContents({ book, current, onChoose }: { book: Book; current: number; onChoose: (choice: ContentsChoice) => void }) {
  const currentPath = book.spine[current]?.path;
  return book.toc.length ? (
    <TOCList entries={book.toc} currentPath={currentPath} onChoose={onChoose} />
  ) : (
    <ol class="toc">
      {book.spine.map((item, index) => (
        <li key={item.path}>
          <button
            type="button"
            class="toc-entry"
            aria-current={index === current ? "location" : undefined}
            onClick={() => onChoose({ location: makeLocation(index) })}
          >
            Section {index + 1}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** Bookmarks or highlights in reading order: choose one to go there, or delete it. */
function AnnotationList({
  items,
  empty,
  onGo,
  onDelete,
}: {
  items: readonly Annotation[];
  empty: [string, string];
  onGo: (annotation: Annotation) => void;
  onDelete: (annotation: Annotation) => void;
}) {
  if (!items.length) {
    return (
      <div class="panel-empty">
        <h3>{empty[0]}</h3>
        <p class="muted">{empty[1]}</p>
      </div>
    );
  }
  return (
    <ul class="annotation-list">
      {items.map((a) => {
        const what = a.kind === "bookmark" ? "bookmark" : "highlight";
        return (
          <li key={a.id} class="annotation">
            <button type="button" class="annotation-go" onClick={() => onGo(a)}>
              <span class="annotation-meta">
                <span class="annotation-chapter">{a.chapterTitle}</span>
                <span class="annotation-percent">{Math.round(a.progression * 100)}%</span>
              </span>
              <span class={`annotation-text${a.kind === "highlight" ? " is-highlight" : ""}${a.text ? "" : " muted"}`}>
                {a.text || "Page without text"}
              </span>
              <span class="annotation-date">{new Date(a.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</span>
            </button>
            <button type="button" class="annotation-delete" aria-label={`Delete ${what}: ${(a.text || "page without text").slice(0, 60)}`} onClick={() => onDelete(a)}>
              <TrashIcon />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Search inside the book. Results are grouped by chapter; choosing one shows it on the page, marked. */
function SearchPanel({
  search,
  chapterTitle,
  onQuery,
  onSearch,
  onGo,
}: {
  search: SearchState;
  /** Heading for a group of search results: a chapter title, or "Page 3 · Section". */
  chapterTitle: (spineIndex: number) => string;
  onQuery: (query: string) => void;
  onSearch: () => void;
  onGo: (result: SearchResult) => void;
}) {
  const groups = new Map<number, SearchResult[]>();
  for (const result of search.results) {
    const group = groups.get(result.spineIndex) ?? [];
    group.push(result);
    groups.set(result.spineIndex, group);
  }
  const count = search.results.length;
  const summary = `${count >= SEARCH_LIMIT ? "First " : ""}${count === 1 ? "1 match" : `${count} matches`}`;
  return (
    <div class="search-panel">
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <label class="search">
          <span class="visually-hidden">Search in book</span>
          <input
            type="search"
            placeholder="Search in Book"
            enterKeyHint="search"
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            autofocus={!search.searchedFor}
            value={search.query}
            onInput={(e) => onQuery((e.currentTarget as HTMLInputElement).value)}
          />
        </label>
      </form>
      {search.searching ? (
        <p class="muted" role="status">
          Searching…
        </p>
      ) : search.error ? (
        <p role="alert">The search couldn't finish: {search.error}</p>
      ) : !search.searchedFor ? (
        <div class="panel-empty">
          <h3>Search This Book</h3>
          <p class="muted">Type a word or phrase and press Search.</p>
        </div>
      ) : count === 0 ? (
        <div class="panel-empty">
          <h3>No Results for “{search.searchedFor}”</h3>
          <p class="muted">Check the spelling or try a new search.</p>
        </div>
      ) : (
        <>
          <p class="muted search-summary" role="status">
            {summary}
          </p>
          {[...groups].map(([spineIndex, results]) => (
            <section key={spineIndex} class="search-group" aria-label={chapterTitle(spineIndex)}>
              <h3 class="search-chapter">{chapterTitle(spineIndex)}</h3>
              <ul class="search-results">
                {results.map((r) => (
                  <li key={`${r.spineIndex}:${r.offset}`}>
                    <button type="button" class="search-result" onClick={() => onGo(r)}>
                      {r.before}
                      <mark>{r.match}</mark>
                      {r.after}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

function TOCList({ entries, currentPath, onChoose }: { entries: readonly TOCEntry[]; currentPath?: string; onChoose: (c: ContentsChoice) => void }) {
  return (
    <ol class="toc">
      {entries.map((entry, index) => (
        <li key={index}>
          {entry.href ? (
            <button
              type="button"
              class="toc-entry"
              aria-current={entry.href.path === currentPath ? "location" : undefined}
              onClick={() => onChoose({ href: entry.href! })}
            >
              {entry.title}
            </button>
          ) : (
            <span class="toc-heading">{entry.title}</span>
          )}
          {entry.children.length > 0 && <TOCList entries={entry.children} currentPath={currentPath} onChoose={onChoose} />}
        </li>
      ))}
    </ol>
  );
}

/** The "Aa" panel: theme, text size, font, spacing, margins and page/scroll layout. */
export function SettingsSheet({
  settings,
  onChange,
  onClose,
}: {
  settings: ReaderSettings;
  onChange: (settings: ReaderSettings) => void;
  onClose: () => void;
}) {
  const set = <K extends keyof ReaderSettings>(key: K, value: ReaderSettings[K]) => onChange({ ...settings, [key]: value });
  return (
    <Dialog title="Reading Settings" onClose={onClose} class="sheet settings-sheet">
      <fieldset class="themes">
        <legend class="visually-hidden">Theme</legend>
        {THEMES.map(({ value, title }) => (
          <label class="theme">
            <input type="radio" name="theme" value={value} checked={settings.theme === value} onChange={() => set("theme", value)} />
            <span class={`swatch swatch-${value}`} style={value === "system" ? undefined : swatchColors(value)} aria-hidden="true">
              Aa
            </span>
            <span>{title}</span>
          </label>
        ))}
      </fieldset>

      <div class="text-size">
        <button
          type="button"
          class="button button-secondary"
          aria-label="Smaller text"
          disabled={!canDecreaseFontSize(settings)}
          onClick={() => onChange(decreaseFontSize(settings))}
        >
          <span class="small-a">A</span>
        </button>
        <span class="text-size-value" aria-live="polite">
          {Math.round(settings.fontScale * 100)}%
        </span>
        <button
          type="button"
          class="button button-secondary"
          aria-label="Larger text"
          disabled={!canIncreaseFontSize(settings)}
          onClick={() => onChange(increaseFontSize(settings))}
        >
          <span class="large-a">A</span>
        </button>
      </div>

      <label class="setting">
        <span>Font</span>
        <select value={settings.font} onChange={(e) => set("font", (e.currentTarget as HTMLSelectElement).value as ReaderSettings["font"])}>
          {FONTS.map(({ value, title }) => (
            <option value={value}>{title}</option>
          ))}
        </select>
      </label>

      <Segmented label="Line spacing" name="spacing" options={SPACINGS} value={settings.spacing} onChange={(v) => set("spacing", v)} />
      <Segmented label="Margins" name="margins" options={MARGINS} value={settings.margins} onChange={(v) => set("margins", v)} />
      <Segmented label="Layout" name="layout" options={LAYOUTS} value={settings.layout} onChange={(v) => set("layout", v)} />

      <div class="dialog-actions">
        <button
          type="button"
          class="button button-secondary"
          disabled={JSON.stringify(settings) === JSON.stringify(DEFAULT_SETTINGS)}
          onClick={() => onChange({ ...DEFAULT_SETTINGS })}
        >
          Reset to Defaults
        </button>
        <button type="button" class="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function Segmented<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: { value: T; title: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset class="setting segmented">
      <legend>{label}</legend>
      <div class="segments">
        {options.map((option) => (
          <label class="segment">
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
            <span>{option.title}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function swatchColors(theme: "light" | "sepia" | "dark") {
  const palette = PALETTES[theme];
  return { background: palette.background, color: palette.text };
}
