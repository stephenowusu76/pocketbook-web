// Cover thumbnails for display: read from IndexedDB once per book and kept as object URLs
// (`blob:`, which the page's CSP allows for images).

import { useEffect, useState } from "preact/hooks";
import type { BookRecord } from "../library/model";
import { getCover } from "../storage/db";

const urls = new Map<string, Promise<string | null>>();

function coverURL(id: string): Promise<string | null> {
  let url = urls.get(id);
  if (!url) {
    url = getCover(id)
      .then((cover) => (cover ? URL.createObjectURL(new Blob([cover.bytes], { type: cover.type })) : null))
      .catch(() => null);
    urls.set(id, url);
  }
  return url;
}

/** Releases a deleted book's cover. */
export function forgetCover(id: string): void {
  const url = urls.get(id);
  urls.delete(id);
  void url?.then((u) => u && URL.revokeObjectURL(u));
}

/** The cover's URL once loaded; null while loading or if the book has none. */
export function useCoverURL(record: Pick<BookRecord, "id" | "hasCover">): string | null {
  const [url, setURL] = useState<string | null>(null);
  useEffect(() => {
    if (!record.hasCover) return setURL(null);
    let live = true;
    void coverURL(record.id).then((u) => live && setURL(u));
    return () => {
      live = false;
    };
  }, [record.id, record.hasCover]);
  return url;
}
