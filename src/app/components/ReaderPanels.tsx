import type { Book } from "../../engine/book";
import type { Href } from "../../engine/href";
import { makeLocation, type Location } from "../../engine/location";
import type { TOCEntry } from "../../engine/model";
import {
  canDecreaseFontSize,
  canIncreaseFontSize,
  decreaseFontSize,
  DEFAULT_SETTINGS,
  FONTS,
  increaseFontSize,
  LAYOUTS,
  MARGINS,
  PALETTES,
  SPACINGS,
  THEMES,
  type ReaderSettings,
} from "../../reader/settings";
import { Dialog } from "./Dialog";

export type ContentsChoice = { href: Href } | { location: Location };

/** The table of contents (nested), or the reading order if the book has none. */
export function ContentsSheet({
  book,
  current,
  onChoose,
  onClose,
}: {
  book: Book;
  current: number;
  onChoose: (choice: ContentsChoice) => void;
  onClose: () => void;
}) {
  const currentPath = book.spine[current]?.path;
  return (
    <Dialog title="Contents" onClose={onClose} class="sheet contents-sheet">
      <p class="muted sheet-subtitle">{book.metadata.title}</p>
      <nav aria-label="Table of contents">
        {book.toc.length ? (
          <TOCList entries={book.toc} currentPath={currentPath} onChoose={onChoose} />
        ) : (
          <ol class="toc">
            {book.spine.map((item, index) => (
              <li key={item.path}>
                <button
                  type="button"
                  class="toc-entry"
                  aria-current={index === current ? "location" : undefined}
                  onClick={() => onChoose({ location: makeLocation(index) })}
                >
                  Section {index + 1}
                </button>
              </li>
            ))}
          </ol>
        )}
      </nav>
      <div class="dialog-actions">
        <button type="button" class="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function TOCList({ entries, currentPath, onChoose }: { entries: readonly TOCEntry[]; currentPath?: string; onChoose: (c: ContentsChoice) => void }) {
  return (
    <ol class="toc">
      {entries.map((entry, index) => (
        <li key={index}>
          {entry.href ? (
            <button
              type="button"
              class="toc-entry"
              aria-current={entry.href.path === currentPath ? "location" : undefined}
              onClick={() => onChoose({ href: entry.href! })}
            >
              {entry.title}
            </button>
          ) : (
            <span class="toc-heading">{entry.title}</span>
          )}
          {entry.children.length > 0 && <TOCList entries={entry.children} currentPath={currentPath} onChoose={onChoose} />}
        </li>
      ))}
    </ol>
  );
}

/** The "Aa" panel: theme, text size, font, spacing, margins and page/scroll layout. */
export function SettingsSheet({
  settings,
  onChange,
  onClose,
}: {
  settings: ReaderSettings;
  onChange: (settings: ReaderSettings) => void;
  onClose: () => void;
}) {
  const set = <K extends keyof ReaderSettings>(key: K, value: ReaderSettings[K]) => onChange({ ...settings, [key]: value });
  return (
    <Dialog title="Reading Settings" onClose={onClose} class="sheet settings-sheet">
      <fieldset class="themes">
        <legend class="visually-hidden">Theme</legend>
        {THEMES.map(({ value, title }) => (
          <label class="theme">
            <input type="radio" name="theme" value={value} checked={settings.theme === value} onChange={() => set("theme", value)} />
            <span class={`swatch swatch-${value}`} style={value === "system" ? undefined : swatchColors(value)} aria-hidden="true">
              Aa
            </span>
            <span>{title}</span>
          </label>
        ))}
      </fieldset>

      <div class="text-size">
        <button
          type="button"
          class="button button-secondary"
          aria-label="Smaller text"
          disabled={!canDecreaseFontSize(settings)}
          onClick={() => onChange(decreaseFontSize(settings))}
        >
          <span class="small-a">A</span>
        </button>
        <span class="text-size-value" aria-live="polite">
          {Math.round(settings.fontScale * 100)}%
        </span>
        <button
          type="button"
          class="button button-secondary"
          aria-label="Larger text"
          disabled={!canIncreaseFontSize(settings)}
          onClick={() => onChange(increaseFontSize(settings))}
        >
          <span class="large-a">A</span>
        </button>
      </div>

      <label class="setting">
        <span>Font</span>
        <select value={settings.font} onChange={(e) => set("font", (e.currentTarget as HTMLSelectElement).value as ReaderSettings["font"])}>
          {FONTS.map(({ value, title }) => (
            <option value={value}>{title}</option>
          ))}
        </select>
      </label>

      <Segmented label="Line spacing" name="spacing" options={SPACINGS} value={settings.spacing} onChange={(v) => set("spacing", v)} />
      <Segmented label="Margins" name="margins" options={MARGINS} value={settings.margins} onChange={(v) => set("margins", v)} />
      <Segmented label="Layout" name="layout" options={LAYOUTS} value={settings.layout} onChange={(v) => set("layout", v)} />

      <div class="dialog-actions">
        <button
          type="button"
          class="button button-secondary"
          disabled={JSON.stringify(settings) === JSON.stringify(DEFAULT_SETTINGS)}
          onClick={() => onChange({ ...DEFAULT_SETTINGS })}
        >
          Reset to Defaults
        </button>
        <button type="button" class="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function Segmented<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: { value: T; title: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset class="setting segmented">
      <legend>{label}</legend>
      <div class="segments">
        {options.map((option) => (
          <label class="segment">
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
            <span>{option.title}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function swatchColors(theme: "light" | "sepia" | "dark") {
  const palette = PALETTES[theme];
  return { background: palette.background, color: palette.text };
}
