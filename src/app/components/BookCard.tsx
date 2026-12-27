import { authorLine, readingStatus, type BookRecord } from "../../library/model";
import { useCoverURL } from "../covers";
import { MoreIcon } from "./Icons";

/** A cover with title, author and reading progress, for the library grid. Tapping it opens the
 *  book; the ⋯ button shows its details. */
export function BookCard({ record, onOpen, onDetails }: { record: BookRecord; onOpen: () => void; onDetails: () => void }) {
  return (
    <div class="book-card-wrap">
      <BookCardButton record={record} onOpen={onOpen} />
      <button type="button" class="book-more" onClick={onDetails} aria-label={`Details for ${record.title}`}>
        <MoreIcon />
      </button>
    </div>
  );
}

/** The card's name, for VoiceOver and Voice Control, is its visible text in order, with hidden
 *  words between ("Alice's Adventures in Wonderland, by Lewis Carroll, 40% read"), so what
 *  Voice Control users see is what they can say. */
function BookCardButton({ record, onOpen }: { record: BookRecord; onOpen: () => void }) {
  const status = readingStatus(record);
  const percent = Math.round(record.progression * 100);
  return (
    <button type="button" class="book-card" onClick={onOpen}>
      <span aria-hidden="true" class="book-card-cover">
        <Cover record={record} />
      </span>
      <span class="book-title">{record.title}</span>
      {record.format === "pdf" && <span class="visually-hidden">, PDF</span>}
      <span class="book-author">
        <span class="visually-hidden">, by </span>
        {authorLine(record)}
      </span>
      <span class="book-status">
        <span class="visually-hidden">, </span>
        {status === "new" && <span class="status-new">New</span>}
        {status === "finished" && (
          <span class="status-finished">
            <span aria-hidden="true">✓ </span>Finished
          </span>
        )}
        {status === "reading" && (
          <>
            <span class="progress-track" aria-hidden="true">
              <span class="progress-fill" style={{ width: `${percent}%` }} />
            </span>
            <span class="progress-percent">
              {percent}%<span class="visually-hidden"> read</span>
            </span>
          </>
        )}
      </span>
    </button>
  );
}

/** The cover thumbnail at a 2:3 book shape, or a generated one if the book has none. */
export function Cover({ record, large }: { record: BookRecord; large?: boolean }) {
  const url = useCoverURL(record);
  return (
    <span class={`cover${large ? " cover-large" : ""}`} data-format={record.format}>
      {url ? (
        <img src={url} alt="" draggable={false} />
      ) : (
        <span class="cover-generated" style={{ "--cover-hue": String(hue(record.title)) }}>
          <span class="cover-generated-title">{record.title}</span>
          <span class="cover-generated-author">{authorLine(record)}</span>
        </span>
      )}
      {record.format === "pdf" && <span class="pdf-badge">PDF</span>}
    </span>
  );
}

/** A stable colour per title, so a generated cover looks the same every time. */
function hue(title: string): number {
  let sum = 0;
  for (const c of title) sum = (sum * 31 + c.codePointAt(0)!) % 360;
  return sum;
}
