// IndexedDB, shared by the page and the service worker. Everything stays in this browser profile.
//
// Book files are stored as 1 MB ArrayBuffer chunks, not as Blobs: WebKit can't store Blobs in
// IndexedDB in private/ephemeral sessions ("Error preparing Blob/File data to be stored"), and
// chunks give random access, so the ZIP reader and (later) PDF.js read only the ranges they need.
//
//   files:  id → { size, chunkSize, chunkCount, type }
//   chunks: [id, index] → ArrayBuffer
//
// Book records, annotations and settings get their own stores in phase 3.

import type { ByteSource } from "../engine/source";

const NAME = "pocketbook";
const VERSION = 1;
const FILES = "files";
const CHUNKS = "chunks";
export const CHUNK_SIZE = 1024 * 1024;

interface FileMeta {
  size: number;
  chunkSize: number;
  chunkCount: number;
  type: string;
}

let opening: Promise<IDBDatabase> | undefined;

export function openDB(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
      if (!db.objectStoreNames.contains(CHUNKS)) db.createObjectStore(CHUNKS);
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab (or the service worker) upgraded the schema: let it, and reopen next time.
      db.onversionchange = () => {
        db.close();
        opening = undefined;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = undefined;
      reject(request.error);
    };
  });
  return opening;
}

/** Closes the shared connection, so the next call opens a fresh one. */
export async function closeDB(): Promise<void> {
  if (!opening) return;
  const db = await opening.catch(() => undefined);
  opening = undefined;
  db?.close();
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("transaction aborted"));
  });
}

const chunkRange = (id: string, first: number, last: number) => IDBKeyRange.bound([id, first], [id, last]);
const allChunks = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

/**
 * Stores a file under `id`, replacing any file already there. Read one chunk at a time, so a large
 * PDF never has to be in memory whole. The file only becomes visible once every chunk is written.
 */
export async function putFile(id: string, file: Blob): Promise<void> {
  const db = await openDB();
  await deleteFile(id);
  const chunkCount = Math.ceil(file.size / CHUNK_SIZE);
  for (let index = 0; index < chunkCount; index++) {
    // Read before opening the transaction: an await on anything but IndexedDB would end it.
    const chunk = await file.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE).arrayBuffer();
    const transaction = db.transaction(CHUNKS, "readwrite");
    transaction.objectStore(CHUNKS).put(chunk, [id, index]);
    await committed(transaction);
  }
  const meta: FileMeta = { size: file.size, chunkSize: CHUNK_SIZE, chunkCount, type: file.type };
  const transaction = db.transaction(FILES, "readwrite");
  transaction.objectStore(FILES).put(meta, id);
  await committed(transaction);
}

/** The stored file, readable by range, or undefined if there's none. */
export async function getFile(id: string): Promise<StoredFile | undefined> {
  const db = await openDB();
  const meta = await done(db.transaction(FILES, "readonly").objectStore(FILES).get(id) as IDBRequest<FileMeta | undefined>);
  return meta ? new StoredFile(id, meta) : undefined;
}

export async function deleteFile(id: string): Promise<void> {
  const db = await openDB();
  const transaction = db.transaction([FILES, CHUNKS], "readwrite");
  transaction.objectStore(FILES).delete(id);
  transaction.objectStore(CHUNKS).delete(allChunks(id));
  await committed(transaction);
}

export class StoredFile implements ByteSource {
  readonly size: number;
  readonly type: string;
  private readonly chunkSize: number;
  /** The last chunk read: the ZIP reader often reads a header, then the data right after it. */
  private cached?: { index: number; bytes: Uint8Array };

  constructor(
    readonly id: string,
    meta: FileMeta,
  ) {
    this.size = meta.size;
    this.type = meta.type;
    this.chunkSize = meta.chunkSize;
  }

  async read(start: number, end: number): Promise<Uint8Array> {
    start = Math.max(0, start);
    end = Math.min(this.size, end);
    if (end <= start) return new Uint8Array(0);
    const first = Math.floor(start / this.chunkSize);
    const last = Math.floor((end - 1) / this.chunkSize);

    let chunks: Uint8Array[];
    if (first === last && this.cached?.index === first) {
      chunks = [this.cached.bytes];
    } else {
      const db = await openDB();
      const store = db.transaction(CHUNKS, "readonly").objectStore(CHUNKS);
      const buffers = await done(store.getAll(chunkRange(this.id, first, last)) as IDBRequest<ArrayBuffer[]>);
      if (buffers.length !== last - first + 1) throw new Error(`stored file ${this.id} is missing chunks`);
      chunks = buffers.map((buffer) => new Uint8Array(buffer));
      this.cached = { index: last, bytes: chunks[chunks.length - 1] };
    }

    const offset = start - first * this.chunkSize;
    if (chunks.length === 1) return chunks[0].subarray(offset, offset + (end - start));
    const out = new Uint8Array(end - start);
    let at = 0;
    let skip = offset;
    for (const chunk of chunks) {
      const piece = chunk.subarray(skip, Math.min(chunk.length, skip + (out.length - at)));
      out.set(piece, at);
      at += piece.length;
      skip = 0;
    }
    return out;
  }
}
