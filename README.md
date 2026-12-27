# PocketBook (web)

An offline EPUB and PDF reader as an installable web app: the web version of `../local_epub`.
See [PLAN.md](PLAN.md) for the design, how "no internet" is enforced, and the roadmap.

**Status: all seven phases done.** Add EPUBs and PDFs (including password-protected PDFs); search,
sort and delete them; read both, with themes, fonts, bookmarks, highlights and search; back the
library up to one file and restore it on another device. All of it offline, and nothing about you
or your books ever leaves the device. `checks.html` tests, in the browser it's opened in, everything
the reader depends on: the service worker serving book files offline, the book frame and its CSP
against a hostile book, highlights and selection, IndexedDB storage, PDF.js, and the EPUB engine.

## Layout

| Path | What |
|---|---|
| `src/engine/` | The EPUB engine (`Book`, package document, TOC, links, locations, search, a strict XML parser), the ZIP reader and writer, the book file server and markup sanitiser. No DOM: runs in the page, the service worker, workers and Node |
| `src/storage/db.ts` | IndexedDB: book files as 1 MB chunks, book records, cover thumbnails |
| `src/reader/` | The EPUB reader: the page script (pagination, anchors, highlights), the controller, settings, the book frame, bookmarks and highlights, search (in a Web Worker) |
| `src/pdf/` | The PDF reader: PDF.js reading by range from storage, the page view (pages or scroll, text layer, highlights, links), and its rules (page text, anchors, sections) |
| `src/app/` | The app (Preact): shell, routes, Library and Settings screens, dialogs, covers |
| `src/library/` | The library: importing (duplicates, metadata, covers, PDF passwords), deleting, tidying, sorting and searching; backup and restore |
| `src/shell/` | The service worker from the page's side: registration, version, updates |
| `src/sw.ts` | Service worker: offline cache and `book/<id>/<path>` |
| `src/checks/` | The device checks page (`checks.html`), including the hostile test book |
| `tests/unit/` | Vitest: the engine (ported from the native app's tests), ZIP, robustness fuzzing, book server, sanitiser, storage |
| `tests/e2e/` | Playwright in Chromium, WebKit and iPhone emulation: the app, library, EPUB and PDF readers, bookmarks, highlights and search, backup and restore, accessibility (axe), the update flow, engine/browser text parity and the device checks, each online and offline and failing on any outside request |
| `tests/fixtures/` | The native app's Gutenberg EPUBs, and the generated test PDFs (`sample.pdf`, `protected.pdf`, `Quarterly_Report.pdf`) |
| `design/`, `scripts/` | App icon source; icon, sample-PDF and public-assets scripts |

## Setup

Needs Node 22 or later.

```sh
npm install
npx playwright install chromium webkit   # for the end-to-end tests and icon rendering
```

## Develop, test, build

```sh
npm run dev         # Vite dev server; the service worker serves book files, app files come from Vite
npm test            # unit tests
npm run e2e         # builds, serves the build, runs the end-to-end tests in Chromium, WebKit and iPhone emulation
npm run e2e:mac     # the same, keeping the Mac's display awake (see below)
npm run build       # typecheck + production build into dist/ (with the page CSP and sw.js)
npm run preview     # serve dist/ on http://localhost:4173
PB_URL=https://stephenowusu76.github.io/pocketbook-web/ npm run e2e   # the same tests against the live site
```

**On a Mac, keep the display awake while the end-to-end tests run** (`npm run e2e:mac`). When the
display sleeps, WebKit stops rendering, its hit-testing goes stale, and every click in the WebKit
and iPhone tests fails with "`<html>` intercepts pointer events". It isn't the app: the same tests
pass with the display on.

`npm run build` copies PDF.js's data files and the sample books into `public/` first (git-ignored).
`npm run icons` re-renders `public/icons/` from `design/app-icon.svg`.

## Running the checks on an iPhone

Service workers need HTTPS (or localhost), so this uses the GitHub Pages deployment. Every push
to `main` runs `.github/workflows/deploy.yml`: unit tests, build, publish. Then:

1. Open `https://<user>.github.io/<repo>/checks.html` in Safari (or Settings → Device checks in
   the app), tap **Run checks**.
2. Share → **Add to Home Screen**, open it from there, run the checks again.
3. Turn on Airplane Mode, open it from the Home Screen, run them again.
4. Tap **Copy report** and paste the result back.

To watch its network traffic, connect the phone to the Mac, turn on Settings → Apps → Safari →
Advanced → Web Inspector, then use Safari on the Mac: Develop → your iPhone → PocketBook.

## Backing up

Settings → **Back Up Library** makes one file ("PocketBook Backup YYYY-MM-DD.zip") with every book,
reading position, bookmark, highlight and the reading settings; save it to Files or download it.
Settings → **Restore from Backup…** brings it back, on this device or another, merging with what's
already there. Remembered PDF passwords aren't in backups: enter them again after restoring.
