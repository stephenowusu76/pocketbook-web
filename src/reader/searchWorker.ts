// Searches a book off the main thread, so a long search never freezes reading. The worker opens
// the stored book itself (IndexedDB works in workers) and keeps it open for the next search.

import { Book } from "../engine/book";
import type { SearchResult } from "../engine/search";
import { getFile } from "../storage/db";

export interface SearchRequest {
  id: number;
  bookID: string;
  query: string;
  limit: number;
}

export type SearchResponse = { id: number; results: SearchResult[] } | { id: number; error: string };

let open: { bookID: string; book: Promise<Book> } | null = null;
let latest = 0;

addEventListener("message", (event: MessageEvent<SearchRequest>) => {
  const { id, bookID, query, limit } = event.data;
  latest = id;
  void (async () => {
    try {
      if (open?.bookID !== bookID) {
        open = {
          bookID,
          book: getFile(bookID).then((file) => {
            if (!file) throw new Error("the book's file is missing");
            return Book.open(file);
          }),
        };
      }
      const book = await open.book;
      // A newer request stops this one between chapters.
      const results = await book.search(query, limit, () => latest !== id);
      if (latest === id) postMessage({ id, results } satisfies SearchResponse);
    } catch (error) {
      open = null;
      postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies SearchResponse);
    }
  })();
});
