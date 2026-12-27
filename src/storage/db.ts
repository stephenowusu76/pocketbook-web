// IndexedDB, shared by the page and the service worker. Everything stays in this browser profile.
//
// Book files are stored as 1 MB ArrayBuffer chunks, not as Blobs: WebKit can't store Blobs in
// IndexedDB in private/ephemeral sessions ("Error preparing Blob/File data to be stored"), and
// chunks give random access, so the ZIP reader and (later) PDF.js read only the ranges they need.
//
//   files:  id → { size, chunkSize, chunkCount, type }
//   chunks: [id, index] → ArrayBuffer
//   books:  id → BookRecord (index: contentHash)        version 2, phase 3
//   covers: id → { bytes: ArrayBuffer, type }            version 2, phase 3
//   annotations: id → Annotation (index: bookID)         version 3, phase 5
//
// A book's file, record and cover share its id.

import type { ByteSource } from "../engine/source";
import type { BookRecord } from "../library/model";
import type { Annotation } from "../reader/annotations";

const NAME = "pocketbook";
const VERSION = 3;
const FILES = "files";
const CHUNKS = "chunks";
const BOOKS = "books";
const COVERS = "covers";
const ANNOTATIONS = "annotations";

export interface StoredCover {
  bytes: ArrayBuffer;
  type: string;
}
export const CHUNK_SIZE = 1024 * 1024;

interface FileMeta {
  size: number;
  chunkSize: number;
  chunkCount: number;
  type: string;
  /** When it was stored (ms since 1970); absent for files stored before phase 3. */
  storedAt?: number;
}

let opening: Promise<IDBDatabase> | undefined;

export function openDB(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
      if (!db.objectStoreNames.contains(CHUNKS)) db.createObjectStore(CHUNKS);
      if (!db.objectStoreNames.contains(BOOKS)) {
        db.createObjectStore(BOOKS, { keyPath: "id" }).createIndex("contentHash", "contentHash", { unique: false });
      }
      if (!db.objectStoreNames.contains(COVERS)) db.createObjectStore(COVERS);
      if (!db.objectStoreNames.contains(ANNOTATIONS)) {
        db.createObjectStore(ANNOTATIONS, { keyPath: "id" }).createIndex("bookID", "bookID", { unique: false });
      }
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
  const meta: FileMeta = { size: file.size, chunkSize: CHUNK_SIZE, chunkCount, type: file.type, storedAt: Date.now() };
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
  readonly storedAt: number | undefined;
  private readonly chunkSize: number;
  /** The last chunk read: the ZIP reader often reads a header, then the data right after it. */
  private cached?: { index: number; bytes: Uint8Array };

  constructor(
    readonly id: string,
    meta: FileMeta,
  ) {
    this.size = meta.size;
    this.type = meta.type;
    this.storedAt = meta.storedAt;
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

// MARK: - Books and covers

export async function getAllBooks(): Promise<BookRecord[]> {
  const db = await openDB();
  return done(db.transaction(BOOKS, "readonly").objectStore(BOOKS).getAll() as IDBRequest<BookRecord[]>);
}

export async function getBook(id: string): Promise<BookRecord | undefined> {
  const db = await openDB();
  return done(db.transaction(BOOKS, "readonly").objectStore(BOOKS).get(id) as IDBRequest<BookRecord | undefined>);
}

export async function findBookByHash(contentHash: string): Promise<BookRecord | undefined> {
  const db = await openDB();
  const index = db.transaction(BOOKS, "readonly").objectStore(BOOKS).index("contentHash");
  return done(index.get(contentHash) as IDBRequest<BookRecord | undefined>);
}

/** Saves a record, and its cover when given, together. */
export async function putBook(record: BookRecord, cover?: StoredCover): Promise<void> {
  const db = await openDB();
  const transaction = db.transaction([BOOKS, COVERS], "readwrite");
  transaction.objectStore(BOOKS).put(record);
  if (cover) transaction.objectStore(COVERS).put(cover, record.id);
  await committed(transaction);
}

export async function getCover(id: string): Promise<StoredCover | undefined> {
  const db = await openDB();
  return done(db.transaction(COVERS, "readonly").objectStore(COVERS).get(id) as IDBRequest<StoredCover | undefined>);
}

/** Removes a book's record, cover, file, bookmarks and highlights in one transaction: all of it
 *  or none. */
export async function deleteBook(id: string): Promise<void> {
  const db = await openDB();
  const transaction = db.transaction([BOOKS, COVERS, FILES, CHUNKS, ANNOTATIONS], "readwrite");
  transaction.objectStore(BOOKS).delete(id);
  transaction.objectStore(COVERS).delete(id);
  transaction.objectStore(FILES).delete(id);
  transaction.objectStore(CHUNKS).delete(allChunks(id));
  deleteAnnotationsOf(transaction.objectStore(ANNOTATIONS), id);
  await committed(transaction);
}

function deleteAnnotationsOf(store: IDBObjectStore, bookID: string): void {
  const cursor = store.index("bookID").openKeyCursor(IDBKeyRange.only(bookID));
  cursor.onsuccess = () => {
    const c = cursor.result;
    if (!c) return;
    store.delete(c.primaryKey);
    c.continue();
  };
}

/** Ids in each store, for tidying up (see Library.reconcile). `annotationBooks`: the books that
 *  have bookmarks or highlights. */
export async function storedIds(): Promise<{ books: string[]; files: string[]; covers: string[]; annotationBooks: string[] }> {
  const db = await openDB();
  const transaction = db.transaction([BOOKS, FILES, COVERS, ANNOTATIONS], "readonly");
  const keys = (store: string) => done(transaction.objectStore(store).getAllKeys() as IDBRequest<string[]>);
  const bookIDs = new Promise<string[]>((resolve, reject) => {
    const found = new Set<string>();
    const cursor = transaction.objectStore(ANNOTATIONS).index("bookID").openKeyCursor(null, "nextunique");
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c) return resolve([...found]);
      found.add(c.key as string);
      c.continue();
    };
    cursor.onerror = () => reject(cursor.error);
  });
  const [books, files, covers, annotationBooks] = await Promise.all([keys(BOOKS), keys(FILES), keys(COVERS), bookIDs]);
  return { books, files, covers, annotationBooks };
}

// MARK: - Bookmarks and highlights

export async function getAnnotations(bookID: string): Promise<Annotation[]> {
  const db = await openDB();
  const index = db.transaction(ANNOTATIONS, "readonly").objectStore(ANNOTATIONS).index("bookID");
  return done(index.getAll(IDBKeyRange.only(bookID)) as IDBRequest<Annotation[]>);
}

export async function putAnnotation(annotation: Annotation): Promise<void> {
  const db = await openDB();
  const transaction = db.transaction(ANNOTATIONS, "readwrite");
  transaction.objectStore(ANNOTATIONS).put(annotation);
  await committed(transaction);
}

export async function deleteAnnotations(ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const db = await openDB();
  const transaction = db.transaction(ANNOTATIONS, "readwrite");
  for (const id of ids) transaction.objectStore(ANNOTATIONS).delete(id);
  await committed(transaction);
}

/** Removes the bookmarks and highlights of a book that's no longer in the library. */
export async function deleteAnnotationsOfBook(bookID: string): Promise<void> {
  const db = await openDB();
  const transaction = db.transaction(ANNOTATIONS, "readwrite");
  deleteAnnotationsOf(transaction.objectStore(ANNOTATIONS), bookID);
  await committed(transaction);
}

export async function deleteCover(id: string): Promise<void> {
  const db = await openDB();
  const transaction = db.transaction(COVERS, "readwrite");
  transaction.objectStore(COVERS).delete(id);
  await committed(transaction);
}

/** Saves where the reader is in a book (and that it was opened), keeping the rest of its record. */
export async function updateBookPosition(
  id: string,
  position: Pick<BookRecord, "location" | "progression" | "lastOpenedAt">,
): Promise<BookRecord | undefined> {
  const db = await openDB();
  const transaction = db.transaction(BOOKS, "readwrite");
  const store = transaction.objectStore(BOOKS);
  const record = await done(store.get(id) as IDBRequest<BookRecord | undefined>);
  if (!record) return undefined;
  const updated: BookRecord = { ...record, ...position };
  store.put(updated);
  await committed(transaction);
  return updated;
}
