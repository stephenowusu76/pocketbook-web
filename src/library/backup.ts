// Backing up and restoring the whole library: one ZIP file with a manifest (the books' records,
// bookmarks and highlights, and the reading settings), every book file and every cover.
//
//   pocketbook-backup.json   { format, version, createdAt, books, annotations, settings }
//   books/<id>.epub|.pdf     each book, stored as is
//   covers/<id>.jpg          cover thumbnails
//
// Writing streams to a sink (see backupWorker.ts), so a library larger than memory can be backed
// up. Restoring copies each book out of the backup as a slice, checks it against the SHA-256 the
// manifest records, and merges: a book already in the library (same file) is kept, and the
// backup's bookmarks and highlights for it are added.
//
// Remembered PDF passwords aren't included: a backup is a file that may end up in cloud storage
// or be sent somewhere, and those passwords are stored unencrypted.

import { EPUBError } from "../engine/errors";
import { sha256OfBlob } from "../engine/sha256";
import { ZipArchive } from "../engine/zip";
import { ZipStreamWriter, type ZipSink } from "../engine/zipStream";
import type { Annotation } from "../reader/annotations";
import { parseSettings, type ReaderSettings } from "../reader/settings";
import {
  CHUNK_SIZE,
  findBookByHash,
  getAllBooks,
  getAnnotations,
  getBook,
  getCover,
  getFile,
  putAnnotation,
  putBook,
  putFile,
  updateBookPosition,
} from "../storage/db";
import type { BookRecord } from "./model";

export const BACKUP_FORMAT = "pocketbook-backup";
export const BACKUP_VERSION = 1;
const MANIFEST = "pocketbook-backup.json";

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: number;
  /** Milliseconds since 1970. */
  createdAt: number;
  books: BookRecord[];
  annotations: Annotation[];
  settings?: ReaderSettings;
}

export interface BackupProgress {
  done: number;
  total: number;
  /** The book being copied. */
  title?: string;
}

/** A file name for a backup made now, e.g. "PocketBook Backup 2026-12-27.zip". */
export function backupFileName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `PocketBook Backup ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.zip`;
}

// MARK: - Writing

export async function writeBackup(
  sink: ZipSink,
  options: { settings?: ReaderSettings; now?: number; onProgress?: (progress: BackupProgress) => void } = {},
): Promise<{ books: number; annotations: number; bytes: number }> {
  const writer = new ZipStreamWriter(sink);
  const records = (await getAllBooks()).sort((a, b) => a.addedAt - b.addedAt);
  const books: BookRecord[] = [];
  const annotations: Annotation[] = [];

  for (const [index, record] of records.entries()) {
    options.onProgress?.({ done: index, total: records.length, title: record.title });
    const file = await getFile(record.id);
    if (!file) continue; // tidied away at the next start; nothing to back up
    await writer.add(bookPath(record), chunks(file));
    const cover = record.hasCover ? await getCover(record.id) : undefined;
    if (cover) await writer.addBytes(coverPath(record), new Uint8Array(cover.bytes));
    const { pdfPassword: _password, ...withoutPassword } = record;
    books.push({ ...withoutPassword, hasCover: !!cover });
    annotations.push(...(await getAnnotations(record.id)));
  }

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: options.now ?? Date.now(),
    books,
    annotations,
    ...(options.settings ? { settings: options.settings } : {}),
  };
  await writer.addBytes(MANIFEST, JSON.stringify(manifest));
  const bytes = await writer.finish();
  options.onProgress?.({ done: records.length, total: records.length });
  return { books: books.length, annotations: annotations.length, bytes };
}

/** A stored file, a chunk at a time (copies: the sink may keep them). */
async function* chunks(file: { size: number; read(start: number, end: number): Promise<Uint8Array> }) {
  for (let at = 0; at < file.size; at += CHUNK_SIZE) yield (await file.read(at, at + CHUNK_SIZE)).slice();
}

const bookPath = (record: Pick<BookRecord, "id" | "format">) => `books/${record.id}.${record.format}`;
const coverPath = (record: Pick<BookRecord, "id">) => `covers/${record.id}.jpg`;

// MARK: - Reading

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

export interface OpenedBackup {
  manifest: BackupManifest;
  archive: ZipArchive;
  file: Blob;
  /** Books in the backup that are already in this library (by their file's content). */
  alreadyHere: number;
}

/** Opens a backup and checks it's one, without restoring anything. */
export async function openBackup(file: Blob): Promise<OpenedBackup> {
  let archive: ZipArchive;
  try {
    archive = await ZipArchive.open(file);
  } catch (error) {
    throw new BackupError(error instanceof EPUBError && error.kind === "notAZip" ? "This file isn't a PocketBook backup." : "This backup is damaged.");
  }
  if (!archive.has(MANIFEST)) throw new BackupError("This file isn't a PocketBook backup.");
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(await archive.readText(MANIFEST)) as BackupManifest;
  } catch {
    throw new BackupError("This backup is damaged: its list of books can't be read.");
  }
  if (manifest?.format !== BACKUP_FORMAT || !Array.isArray(manifest.books) || !Array.isArray(manifest.annotations)) {
    throw new BackupError("This file isn't a PocketBook backup.");
  }
  if (manifest.version > BACKUP_VERSION) throw new BackupError("This backup was made by a newer version of PocketBook. Update the app, then restore it.");
  let alreadyHere = 0;
  for (const book of manifest.books) if (await findBookByHash(String(book.contentHash))) alreadyHere++;
  return { manifest, archive, file, alreadyHere };
}

export interface RestoreSummary {
  added: number;
  /** Already in the library: kept, with the backup's bookmarks and highlights added. */
  alreadyHere: number;
  /** Missing from the backup, or not matching their checksum. */
  damaged: string[];
  annotations: number;
  settings?: ReaderSettings;
}

export async function restoreBackup(
  backup: OpenedBackup,
  options: { onProgress?: (progress: BackupProgress) => void; newID?: () => string } = {},
): Promise<RestoreSummary> {
  const { manifest, archive, file } = backup;
  const newID = options.newID ?? (() => crypto.randomUUID());
  const summary: RestoreSummary = { added: 0, alreadyHere: 0, damaged: [], annotations: 0 };
  /** The backup's book ids → ids in this library. */
  const ids = new Map<string, string>();

  for (const [index, book] of manifest.books.entries()) {
    options.onProgress?.({ done: index, total: manifest.books.length, title: book.title });
    const existing = await findBookByHash(book.contentHash);
    if (existing) {
      ids.set(book.id, existing.id);
      summary.alreadyHere++;
      // Keep whichever reading position is more recent.
      if ((book.lastOpenedAt ?? 0) > (existing.lastOpenedAt ?? 0) && book.location) {
        await updateBookPosition(existing.id, { location: book.location, progression: book.progression, lastOpenedAt: book.lastOpenedAt });
      }
      continue;
    }

    const entry = archive.entry(bookPath(book));
    if (!entry) {
      summary.damaged.push(book.title);
      continue;
    }
    let slice: Blob;
    try {
      const [start, end] = await archive.storedRange(entry);
      slice = file.slice(start, end);
    } catch {
      summary.damaged.push(book.title);
      continue;
    }
    if ((await sha256OfBlob(slice)) !== book.contentHash) {
      summary.damaged.push(book.title);
      continue;
    }

    // Keep the backup's id unless this library already uses it for another book.
    const id = (await getBook(book.id)) ? newID() : book.id;
    const coverEntry = book.hasCover ? archive.entry(coverPath(book)) : undefined;
    const cover = coverEntry ? await archive.readEntry(coverEntry).catch(() => null) : null;
    await putFile(id, slice);
    const { pdfPassword: _password, ...record } = book;
    await putBook({ ...record, id, hasCover: !!cover }, cover ? { bytes: cover.slice().buffer, type: "image/jpeg" } : undefined);
    ids.set(book.id, id);
    summary.added++;
  }

  // Bookmarks and highlights, for the books now in the library, skipping ones already there.
  const known = new Map<string, Set<string>>();
  for (const annotation of manifest.annotations) {
    const bookID = ids.get(annotation.bookID);
    if (!bookID) continue;
    if (!known.has(bookID)) known.set(bookID, new Set((await getAnnotations(bookID)).map((a) => a.id)));
    const existing = known.get(bookID)!;
    if (existing.has(annotation.id)) continue;
    await putAnnotation({ ...annotation, bookID });
    existing.add(annotation.id);
    summary.annotations++;
  }

  if (manifest.settings) summary.settings = parseSettings(manifest.settings);
  options.onProgress?.({ done: manifest.books.length, total: manifest.books.length });
  return summary;
}
