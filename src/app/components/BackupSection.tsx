import { useRef, useState } from "preact/hooks";
import { BackupError, openBackup, restoreBackup, type BackupProgress, type OpenedBackup, type RestoreSummary } from "../../library/backup";
import { canShare, downloadBackup, makeBackup, shareBackup, type MadeBackup } from "../../library/backupClient";
import { loadSettings, saveSettings } from "../../reader/settings";
import { formatBytes } from "../hooks";
import { libraryStore } from "../libraryStore";
import { Dialog } from "./Dialog";

type State =
  | { step: "idle" }
  | { step: "working"; verb: "Backing up" | "Restoring"; progress: BackupProgress | null }
  | { step: "made"; backup: MadeBackup }
  | { step: "confirm"; opened: OpenedBackup; name: string }
  | { step: "restored"; summary: RestoreSummary }
  | { step: "failed"; title: string; message: string };

/** Settings → Backup: making a backup file, and restoring from one. */
export function BackupSection() {
  const [state, setState] = useState<State>({ step: "idle" });
  const input = useRef<HTMLInputElement>(null);
  const busy = state.step === "working";

  async function backUp() {
    setState({ step: "working", verb: "Backing up", progress: null });
    try {
      const backup = await makeBackup(loadSettings(), (progress) => setState({ step: "working", verb: "Backing up", progress }));
      setState({ step: "made", backup });
    } catch (error) {
      setState({ step: "failed", title: "Backup Failed", message: error instanceof Error ? error.message : String(error) });
    }
  }

  async function choose(file: File) {
    try {
      setState({ step: "confirm", opened: await openBackup(file), name: file.name });
    } catch (error) {
      setState({ step: "failed", title: "Can't Restore", message: error instanceof BackupError ? error.message : "This backup couldn't be read." });
    }
  }

  async function restore(opened: OpenedBackup) {
    setState({ step: "working", verb: "Restoring", progress: null });
    try {
      const summary = await restoreBackup(opened, { onProgress: (progress) => setState({ step: "working", verb: "Restoring", progress }) });
      if (summary.settings) saveSettings(summary.settings);
      await libraryStore.refresh();
      setState({ step: "restored", summary });
    } catch (error) {
      const message =
        error instanceof DOMException && error.name === "QuotaExceededError"
          ? "There isn't enough storage space left on this device. Books restored so far have been kept."
          : error instanceof Error
            ? error.message
            : String(error);
      await libraryStore.refresh();
      setState({ step: "failed", title: "Restore Stopped", message });
    }
  }

  const close = () => setState({ step: "idle" });

  return (
    <section class="group" aria-label="Backup">
      <h2 class="group-title">Backup</h2>
      <div class="group-body">
        <div class="row row-stack">
          <button type="button" class="button" disabled={busy} onClick={() => void backUp()}>
            Back Up Library
          </button>
          <button type="button" class="button button-secondary" disabled={busy} onClick={() => input.current?.click()}>
            Restore from Backup…
          </button>
          {state.step === "working" && (
            <p class="muted" role="status" id="backup-progress">
              {state.verb}
              {state.progress && state.progress.total > 0
                ? ` ${Math.min(state.progress.done + 1, state.progress.total)} of ${state.progress.total}${state.progress.title ? `: “${state.progress.title}”` : ""}`
                : ""}
              …
            </p>
          )}
        </div>
      </div>
      <p class="group-footer">
        One file with your books, reading positions, bookmarks, highlights and reading settings, to keep somewhere safe or move
        to another device. Remembered PDF passwords aren't included.
      </p>
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        hidden
        data-testid="restore-input"
        onChange={(e) => {
          const target = e.currentTarget as HTMLInputElement;
          const file = target.files?.[0];
          target.value = "";
          if (file) void choose(file);
        }}
      />

      {state.step === "made" && <BackupReady backup={state.backup} onClose={close} />}
      {state.step === "confirm" && (
        <Dialog title="Restore from Backup?" onClose={close}>
          <p>
            “{state.name}”, made {new Date(state.opened.manifest.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}:{" "}
            {plural(state.opened.manifest.books.length, "book")}
            {state.opened.alreadyHere ? ` (${state.opened.alreadyHere} already in your library)` : ""} and{" "}
            {plural(state.opened.manifest.annotations.length, "bookmark or highlight", "bookmarks and highlights")}.
          </p>
          <p class="dialog-note">Books you already have are kept, with any bookmarks and highlights from the backup added. Your reading settings are replaced by the backup's.</p>
          <div class="dialog-actions">
            <button type="button" class="button button-secondary" onClick={close} autofocus>
              Cancel
            </button>
            <button type="button" class="button" onClick={() => void restore(state.opened)}>
              Restore
            </button>
          </div>
        </Dialog>
      )}
      {state.step === "restored" && (
        <Dialog title="Restore Complete" onClose={close}>
          <p>
            {state.summary.added ? `Added ${plural(state.summary.added, "book")}.` : "No new books."}
            {state.summary.alreadyHere ? ` ${plural(state.summary.alreadyHere, "book was", "books were")} already in your library.` : ""}
          </p>
          {state.summary.annotations > 0 && (
            <p>Added {plural(state.summary.annotations, "bookmark or highlight", "bookmarks and highlights")}.</p>
          )}
          {state.summary.damaged.length > 0 && (
            <p>
              {state.summary.damaged.length === 1 ? "One book was" : `${state.summary.damaged.length} books were`} damaged in the backup and
              not restored: {state.summary.damaged.map((t) => `“${t}”`).join(", ")}.
            </p>
          )}
          {state.summary.settings && <p class="dialog-note">Reading settings restored.</p>}
          <div class="dialog-actions">
            <button type="button" class="button" onClick={close} autofocus>
              Done
            </button>
          </div>
        </Dialog>
      )}
      {state.step === "failed" && (
        <Dialog title={state.title} onClose={close}>
          <p>{state.message}</p>
          <div class="dialog-actions">
            <button type="button" class="button" onClick={close} autofocus>
              OK
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function BackupReady({ backup, onClose }: { backup: MadeBackup; onClose: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const shareable = canShare(backup.file);
  return (
    <Dialog title="Backup Ready" onClose={onClose}>
      <p>
        {plural(backup.books, "book")} and {plural(backup.annotations, "bookmark or highlight", "bookmarks and highlights")} in “
        {backup.file.name}” ({formatBytes(backup.file.size)}).
      </p>
      <p class="dialog-note">
        {shareable ? "Save it to Files (or iCloud Drive), AirDrop it, or download it." : "Download it, then keep it somewhere safe."}
      </p>
      {problem && <p role="alert">{problem}</p>}
      <div class="dialog-actions">
        {shareable && (
          <button
            type="button"
            class="button"
            onClick={() =>
              void shareBackup(backup.file).catch((error: unknown) => {
                if ((error as { name?: string })?.name !== "AbortError") setProblem("It couldn't be shared. Try Download instead.");
              })
            }
          >
            Save to Files…
          </button>
        )}
        <button type="button" class={shareable ? "button button-secondary" : "button"} onClick={() => downloadBackup(backup.file)}>
          Download
        </button>
        <button type="button" class="button button-secondary" onClick={onClose} autofocus>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
