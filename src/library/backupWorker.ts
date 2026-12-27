// Makes a backup off the main thread, written straight into a file in the origin-private file
// system (OPFS) with a synchronous access handle, so memory use stays flat however large the
// library is. The page then hands that file to the share sheet or a download.

import type { ReaderSettings } from "../reader/settings";
import { writeBackup, type BackupProgress } from "./backup";

export type BackupWorkerRequest = { name: string; settings: ReaderSettings };
export type BackupWorkerMessage =
  | ({ type: "progress" } & BackupProgress)
  | { type: "done"; name: string; books: number; annotations: number; bytes: number }
  | { type: "unsupported" }
  | { type: "error"; message: string };

interface SyncAccessHandle {
  write(bytes: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

const send = (message: BackupWorkerMessage) => postMessage(message);

addEventListener("message", (event: MessageEvent<BackupWorkerRequest>) => {
  void (async () => {
    const { name, settings } = event.data;
    let access: SyncAccessHandle;
    try {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(name, { create: true });
      access = await (handle as unknown as { createSyncAccessHandle(): Promise<SyncAccessHandle> }).createSyncAccessHandle();
    } catch {
      return send({ type: "unsupported" }); // no OPFS here (e.g. private browsing): the page makes it in memory
    }
    try {
      access.truncate(0);
      let at = 0;
      const result = await writeBackup(
        {
          write(bytes) {
            at += access.write(bytes, { at });
          },
        },
        { settings, onProgress: (progress) => send({ type: "progress", ...progress }) },
      );
      access.flush();
      send({ type: "done", name, ...result });
    } catch (error) {
      send({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      access.close();
    }
  })();
});
