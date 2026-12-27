import { useMemo, useRef, useState } from "preact/hooks";
import { matchesSearch, SORT_LABELS, sortBooks, type BookRecord, type LibrarySort } from "../../library/model";
import { BookCard } from "../components/BookCard";
import { PlusIcon, SortIcon } from "../components/Icons";
import { BookDetails, ImportReport, PasswordDialog, type PasswordRequest } from "../components/LibraryDialogs";
import { libraryStore, useLibrary, type ImportSummary } from "../libraryStore";
import { routeHref } from "../router";

const ACCEPT = ".epub,.pdf,application/epub+zip,application/pdf";
const SORT_KEY = "librarySort";

export function Library() {
  const { books, loaded, importing } = useLibrary();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<LibrarySort>(savedSort);
  const [details, setDetails] = useState<BookRecord | null>(null);
  const [password, setPassword] = useState<PasswordRequest | null>(null);
  const [report, setReport] = useState<ImportSummary | null>(null);
  const [dropping, setDropping] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const visible = useMemo(() => sortBooks(books.filter((b) => matchesSearch(b, query)), sort), [books, query, sort]);

  async function add(files: File[]) {
    if (!files.length || importing) return;
    const summary = await libraryStore.importFiles(files, (name, retry) =>
      new Promise((resolve) =>
        setPassword({
          name,
          retry,
          resolve: (answer) => {
            setPassword(null);
            resolve(answer);
          },
        }),
      ),
    );
    if (summary.failed.length || summary.duplicates.length) setReport(summary);
  }

  const chooseFiles = () => input.current?.click();

  return (
    <div
      class={`library${dropping ? " dropping" : ""}`}
      onDragOver={(event) => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDropping(false);
        void add([...(event.dataTransfer?.files ?? [])]);
      }}
    >
      <header class="screen-header screen-header-actions">
        <h1>Library</h1>
        <div class="header-actions">
          {books.length > 1 && (
            <label class="icon-button sort-picker" title="Sort">
              <SortIcon />
              <span class="visually-hidden">Sort by</span>
              <select
                value={sort}
                onChange={(e) => {
                  const value = (e.currentTarget as HTMLSelectElement).value as LibrarySort;
                  setSort(value);
                  saveSort(value);
                }}
              >
                {(Object.keys(SORT_LABELS) as LibrarySort[]).map((key) => (
                  <option value={key}>{SORT_LABELS[key]}</option>
                ))}
              </select>
            </label>
          )}
          <button type="button" class="icon-button" onClick={chooseFiles} disabled={!!importing} aria-label="Add books">
            <PlusIcon />
          </button>
        </div>
      </header>

      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        data-testid="file-input"
        onChange={(e) => {
          const target = e.currentTarget as HTMLInputElement;
          const files = [...(target.files ?? [])];
          target.value = ""; // choosing the same file again still fires
          void add(files);
        }}
      />

      {importing && (
        <p class="import-status" role="status">
          Adding {importing.total > 1 ? `${importing.done + 1} of ${importing.total}: ` : ""}“{importing.current}”…
        </p>
      )}

      {books.length > 0 && (
        <label class="search">
          <span class="visually-hidden">Search the library</span>
          <input
            type="search"
            placeholder="Title or Author"
            value={query}
            onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
          />
        </label>
      )}

      {!loaded ? null : books.length === 0 ? (
        <section class="empty-state" aria-labelledby="empty-title">
          <img src="icons/icon.svg" alt="" width="88" height="88" class="empty-icon" />
          <h2 id="empty-title">No books yet</h2>
          <p>Add EPUB or PDF files from Files, or drag them here.</p>
          <p class="muted">Books stay on this device, and you can read them with no connection.</p>
          <button type="button" class="button" onClick={chooseFiles} disabled={!!importing}>
            Add Books
          </button>
        </section>
      ) : visible.length === 0 ? (
        <section class="empty-state empty-search">
          <h2>No results for “{query.trim()}”</h2>
          <p class="muted">Check the spelling or try a new search.</p>
        </section>
      ) : (
        <ul class="book-grid" aria-label="Books">
          {visible.map((record) => (
            <li key={record.id}>
              <BookCard
                record={record}
                onOpen={() => {
                  // PDFs open in the reader from phase 6; until then, their details.
                  if (record.format === "epub") location.hash = routeHref({ name: "read", id: record.id });
                  else setDetails(record);
                }}
                onDetails={() => setDetails(record)}
              />
            </li>
          ))}
        </ul>
      )}

      {dropping && <div class="drop-overlay" aria-hidden="true" />}
      {password && <PasswordDialog key={`${password.name}-${password.retry}`} request={password} />}
      {report && <ImportReport summary={report} onClose={() => setReport(null)} />}
      {details && (
        <BookDetails
          record={details}
          onClose={() => setDetails(null)}
          onDelete={async () => {
            await libraryStore.delete(details.id);
            setDetails(null);
          }}
        />
      )}
    </div>
  );
}

function savedSort(): LibrarySort {
  try {
    const value = localStorage.getItem(SORT_KEY);
    if (value && value in SORT_LABELS) return value as LibrarySort;
  } catch {
    /* storage unavailable: use the default */
  }
  return "recent";
}

function saveSort(sort: LibrarySort): void {
  try {
    localStorage.setItem(SORT_KEY, sort);
  } catch {
    /* not remembered, which is fine */
  }
}
