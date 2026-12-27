// Making a backup file and handing it over: in a worker writing into the origin-private file
// system where possible (memory use stays flat), otherwise in memory. The file can then be shared
// (the iOS share sheet: Save to Files, AirDrop…) or downloaded.

import type { ReaderSettings } from "../reader/settings";
import { backupFileName, writeBackup, type BackupProgress } from "./backup";
import type { BackupWorkerMessage, BackupWorkerRequest } from "./backupWorker";

export interface MadeBackup {
  file: File;
  books: number;
  annotations: number;
}

export async function makeBackup(settings: ReaderSettings, onProgress: (progress: BackupProgress) => void): Promise<MadeBackup> {
  const name = backupFileName();
  await removeOldBackups();
  const inWorker = await new Promise<MadeBackup | null>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./backupWorker.ts", import.meta.url), { type: "module" });
    } catch {
      return resolve(null);
    }
    worker.addEventListener("message", (event: MessageEvent<BackupWorkerMessage>) => {
      const message = event.data;
      if (message.type === "progress") return onProgress(message);
      worker.terminate();
      if (message.type === "unsupported") return resolve(null);
      if (message.type === "error") return reject(new Error(message.message));
      void navigator.storage
        .getDirectory()
        .then((root) => root.getFileHandle(message.name))
        .then((handle) => handle.getFile())
        .then((file) => resolve({ file, books: message.books, annotations: message.annotations }), reject);
    });
    worker.addEventListener("error", () => {
      worker.terminate();
      resolve(null);
    });
    worker.postMessage({ name, settings } satisfies BackupWorkerRequest);
  });
  if (inWorker) return inWorker;

  // In memory: fine for most libraries; very large ones may not fit.
  const parts: BlobPart[] = [];
  const result = await writeBackup({ write: (bytes) => void parts.push(bytes.slice()) }, { settings, onProgress });
  return { file: new File(parts, name, { type: "application/zip" }), books: result.books, annotations: result.annotations };
}

/** Backup files made before are only kept until they've been saved: clear them out. */
export async function removeOldBackups(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) {
      if (name.startsWith("PocketBook Backup")) names.push(name);
    }
    for (const name of names) await root.removeEntry(name).catch(() => {});
  } catch {
    /* no OPFS: nothing to clear */
  }
}

export function canShare(file: File): boolean {
  try {
    return typeof navigator.share === "function" && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

export async function shareBackup(file: File): Promise<void> {
  await navigator.share({ files: [file], title: file.name });
}

export function downloadBackup(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
