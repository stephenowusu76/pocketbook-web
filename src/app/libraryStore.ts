// The library as the screens see it: the list of books, importing with progress and password
// prompts, deleting, and keeping other open tabs in step.

import { useEffect, useState } from "preact/hooks";
import { EPUBError } from "../engine/errors";
import { ImportProblem, Library } from "../library/library";
import type { BookRecord } from "../library/model";
import { browserPlatform } from "../library/platform";
import { forgetCover } from "./covers";

export interface ImportProgress {
  done: number;
  total: number;
  current: string;
}

export interface ImportSummary {
  added: BookRecord[];
  duplicates: BookRecord[];
  /** Protected PDFs whose password prompt was cancelled. */
  skipped: string[];
  failed: { name: string; reason: string }[];
}

/** Asks for a protected PDF's password. Null: cancelled. */
export type AskPassword = (name: string, retry: boolean) => Promise<{ password: string; remember: boolean } | null>;

interface State {
  books: BookRecord[];
  loaded: boolean;
  importing: ImportProgress | null;
}

const BOOK_FILE = /\.(epub|pdf)$/i;
const BOOK_TYPES = new Set(["application/epub+zip", "application/pdf"]);

class LibraryStore {
  private state: State = { books: [], loaded: false, importing: null };
  private readonly listeners = new Set<() => void>();
  private readonly library = new Library(browserPlatform);
  private readonly channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("pocketbook-library") : null;
  private loading: Promise<void> | undefined;

  constructor() {
    // Another tab added or removed books.
    this.channel?.addEventListener("message", () => void this.refresh());
  }

  get snapshot(): State {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Tidies up after anything interrupted, then loads the list. Once per page load. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      await this.library.reconcile().catch((error) => console.error("library tidy-up failed", error));
      await this.refresh();
    })();
    return this.loading;
  }

  async importFiles(files: File[], askPassword: AskPassword): Promise<ImportSummary> {
    const summary: ImportSummary = { added: [], duplicates: [], skipped: [], failed: [] };
    for (const [index, file] of files.entries()) {
      this.set({ importing: { done: index, total: files.length, current: file.name } });
      if (!BOOK_FILE.test(file.name) && !BOOK_TYPES.has(file.type)) {
        summary.failed.push({ name: file.name, reason: "Only EPUB and PDF files can be added." });
        continue;
      }
      let password: string | undefined;
      let remember = false;
      for (;;) {
        try {
          const result = await this.library.importBook(file, { password, rememberPassword: remember });
          (result.status === "added" ? summary.added : summary.duplicates).push(result.record);
          break;
        } catch (error) {
          if (error instanceof ImportProblem && (error.kind === "needsPassword" || error.kind === "wrongPassword")) {
            const answer = await askPassword(file.name, error.kind === "wrongPassword");
            if (!answer) {
              summary.skipped.push(file.name);
              break;
            }
            ({ password, remember } = answer);
            continue;
          }
          summary.failed.push({ name: file.name, reason: describe(error) });
          break;
        }
      }
    }
    this.set({ importing: null });
    await this.refresh();
    if (summary.added.length) this.channel?.postMessage("changed");
    return summary;
  }

  async delete(id: string): Promise<void> {
    await this.library.delete(id);
    // The service worker may still have the book's archive open.
    navigator.serviceWorker?.controller?.postMessage({ type: "forget", id });
    forgetCover(id);
    await this.refresh();
    this.channel?.postMessage("changed");
  }

  /** Reloads the list (e.g. after reading changed a book's progress). */
  async refresh(): Promise<void> {
    this.set({ books: await this.library.list(), loaded: true });
  }

  private set(changes: Partial<State>): void {
    this.state = { ...this.state, ...changes };
    for (const listener of this.listeners) listener();
  }
}

function describe(error: unknown): string {
  if (error instanceof EPUBError || error instanceof ImportProblem) return error.message;
  if (error instanceof DOMException && error.name === "QuotaExceededError") return "There isn't enough storage space left on this device.";
  return "Something unexpected went wrong while reading it.";
}

export const libraryStore = new LibraryStore();

export function useLibrary(): State {
  const [state, setState] = useState(libraryStore.snapshot);
  useEffect(() => {
    const unsubscribe = libraryStore.subscribe(() => setState(libraryStore.snapshot));
    void libraryStore.load();
    setState(libraryStore.snapshot);
    return unsubscribe;
  }, []);
  return state;
}
