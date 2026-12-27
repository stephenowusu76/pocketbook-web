import { useState } from "preact/hooks";
import { authorLine, readingStatus, type BookRecord } from "../../library/model";
import { formatBytes } from "../hooks";
import { routeHref } from "../router";
import type { ImportSummary } from "../libraryStore";
import { Cover } from "./BookCard";
import { Dialog } from "./Dialog";

export interface PasswordRequest {
  name: string;
  retry: boolean;
  resolve: (answer: { password: string; remember: boolean } | null) => void;
}

/** Asks for a protected PDF's password, with "Remember on this device" (off by default). */
export function PasswordDialog({ request }: { request: PasswordRequest }) {
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  return (
    <Dialog title={request.retry ? "Wrong Password" : "Password Required"} onClose={() => request.resolve(null)}>
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (password) request.resolve({ password, remember });
        }}
      >
        <p>
          {request.retry
            ? `That password didn't open “${request.name}”. Try again.`
            : `“${request.name}” is protected. Enter its password to add it.`}
        </p>
        <label class="field">
          <span class="visually-hidden">Password</span>
          <input
            type="password"
            name="password"
            placeholder="Password"
            autocomplete="off"
            autofocus
            value={password}
            onInput={(e) => setPassword((e.currentTarget as HTMLInputElement).value)}
          />
        </label>
        <label class="checkbox">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember((e.currentTarget as HTMLInputElement).checked)} />
          <span>Remember on this device</span>
        </label>
        <p class="dialog-note">
          A remembered password is stored, unencrypted, in this browser on this device, so the PDF opens without asking.
          Otherwise you'll be asked each time you open it.
        </p>
        <div class="dialog-actions">
          <button type="button" class="button button-secondary" onClick={() => request.resolve(null)}>
            Cancel
          </button>
          <button type="submit" class="button" disabled={!password}>
            Add
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** What happened after adding books, when there's something worth saying. */
export function ImportReport({ summary, onClose }: { summary: ImportSummary; onClose: () => void }) {
  const failed = summary.failed.length > 0;
  return (
    <Dialog title={failed ? "Some Books Weren't Added" : "Already in Your Library"} onClose={onClose}>
      {summary.added.length > 0 && <p>Added {plural(summary.added.length, "book")}.</p>}
      {summary.duplicates.length > 0 && (
        <p>
          {summary.duplicates.length === 1
            ? `“${summary.duplicates[0].title}” is already in your library.`
            : `${summary.duplicates.length} books were already in your library.`}
        </p>
      )}
      {summary.failed.map(({ name, reason }) => (
        <p key={name}>
          <strong>“{name}”</strong> wasn't added. {reason}
        </p>
      ))}
      <div class="dialog-actions">
        <button type="button" class="button" onClick={onClose} autofocus>
          OK
        </button>
      </div>
    </Dialog>
  );
}

/** A book's details, and deleting it. (Opening books arrives with the reader.) */
export function BookDetails({ record, onDelete, onClose }: { record: BookRecord; onDelete: () => Promise<void>; onClose: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const status = readingStatus(record);

  if (confirming) {
    return (
      // Its own key: a fresh <dialog>, opened anew, so focus starts on Cancel.
      <Dialog key="confirm" title={`Delete “${record.title}”?`} onClose={() => setConfirming(false)}>
        <p>The book and your reading position will be removed from this device.</p>
        <div class="dialog-actions">
          <button type="button" class="button button-secondary" onClick={() => setConfirming(false)} autofocus>
            Cancel
          </button>
          <button
            type="button"
            class="button button-destructive"
            disabled={deleting}
            onClick={async () => {
              setDeleting(true);
              await onDelete();
            }}
          >
            Delete Book
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog key="details" onClose={onClose} class="details" labelledBy="details-title">
      <div class="details-head">
        <Cover record={record} large />
        <div>
          <h2 id="details-title" class="dialog-title">
            {record.title}
          </h2>
          <p class="muted">{authorLine(record)}</p>
        </div>
      </div>
      <dl class="details-list">
        <div>
          <dt>Format</dt>
          <dd>{record.format.toUpperCase()}</dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{formatBytes(record.size)}</dd>
        </div>
        <div>
          <dt>Added</dt>
          <dd>{new Date(record.addedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</dd>
        </div>
        <div>
          <dt>Progress</dt>
          <dd>{status === "new" ? "Not started" : status === "finished" ? "Finished" : `${Math.round(record.progression * 100)}%`}</dd>
        </div>
        {record.pdfPassword && (
          <div>
            <dt>Password</dt>
            <dd>Remembered on this device</dd>
          </div>
        )}
      </dl>
      {record.format === "pdf" && <p class="dialog-note">Reading PDFs arrives in a later update.</p>}
      <div class="dialog-actions">
        <button type="button" class="button button-destructive-quiet" onClick={() => setConfirming(true)}>
          Delete Book…
        </button>
        {record.format === "epub" && (
          <a class="button button-secondary" href={routeHref({ name: "read", id: record.id })}>
            Read
          </a>
        )}
        {/* Focus starts here, never on the destructive button. */}
        <button type="button" class="button" onClick={onClose} autofocus>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
