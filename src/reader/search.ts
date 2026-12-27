// Search in the open book, run by searchWorker.ts. A newer search supersedes an older one, whose
// promise then resolves to null.

import type { SearchResult } from "../engine/search";
import type { SearchRequest, SearchResponse } from "./searchWorker";

export const SEARCH_LIMIT = 1000;

export class BookSearcher {
  private readonly worker = new Worker(new URL("./searchWorker.ts", import.meta.url), { type: "module" });
  private nextID = 0;
  private waiting: { id: number; resolve: (results: SearchResult[] | null) => void; reject: (error: Error) => void } | null = null;

  constructor(private readonly bookID: string) {
    this.worker.addEventListener("message", (event: MessageEvent<SearchResponse>) => {
      const response = event.data;
      if (!this.waiting || response.id !== this.waiting.id) return;
      const { resolve, reject } = this.waiting;
      this.waiting = null;
      if ("error" in response) reject(new Error(response.error));
      else resolve(response.results);
    });
  }

  search(query: string, limit = SEARCH_LIMIT): Promise<SearchResult[] | null> {
    this.waiting?.resolve(null); // superseded
    const id = ++this.nextID;
    return new Promise((resolve, reject) => {
      this.waiting = { id, resolve, reject };
      this.worker.postMessage({ id, bookID: this.bookID, query, limit } satisfies SearchRequest);
    });
  }

  dispose(): void {
    this.waiting?.resolve(null);
    this.waiting = null;
    this.worker.terminate();
  }
}
