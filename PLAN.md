# PocketBook (web): Plan

Goal: the same offline EPUB and PDF reader as the native app in `../local_epub`, as an installable
**progressive web app**: one codebase for iPhone, Mac and anything else with a modern browser, with
no Xcode, no 7-day re-signing and no renewal script. Your books, progress and highlights never
leave the device.

---

## 1. Approach

**Vite + TypeScript, a service worker that caches the whole app, and no runtime dependencies
except PDF.js** (bundled, never loaded from a CDN). UI framework: Preact, added in phase 2; phase 0
is plain TypeScript.

The native app's original plan turned the PWA down for three reasons. Where each stands:

| Concern | Where it stands | How we handle it |
|---|---|---|
| **Storage eviction** | Safari's 7-day limit on script-written storage doesn't apply to Home Screen apps; `navigator.storage.persist()` asks the browser to keep the data. | Install to the Home Screen, ask for persistent storage, and build **Backup / Restore** early (it doubles as moving a library between devices). |
| **File access** | Import with the file picker and drag-and-drop works everywhere. Safari has no "Open in PocketBook" from Files or the share sheet. | The **+** button, and drag-and-drop on the Mac. |
| **Locking it down** | Not enforced by the OS as on native. The browser fetches the app from an HTTPS host once and checks it for updates now and then. | Strict CSPs, book pages sandboxed by their response headers, every book file served by the service worker (§2). No data about you or your books ever leaves the device. The only requests are for the app's own files. |

### How the native app maps across

| local_epub (Swift) | pocket_book (web) |
|---|---|
| `EPUBCore` ZIP reader (Compression.framework) | `src/engine/zip.ts`: same limits and checks, browser's `DecompressionStream("deflate-raw")`, reads only the byte ranges it needs |
| `XMLTree` / `HTMLEntities` | `DOMParser` in the page (service workers have none), HTML parsing as fallback |
| `Container`, `PackageDocument`, `TOCParser`, `Href`, `Search` | Ported almost line for line (phase 1) |
| `epub://` scheme handler with CSP | `src/engine/bookServer.ts` in the service worker: `book/<id>/<path>` from IndexedDB, CSP on every response |
| WKWebView, book JS off, reader in the "client world" | A same-origin iframe whose page arrives sandboxed (`sandbox allow-same-origin` in its CSP); the reader code runs in the app page and works on the frame's document |
| `reader.js` | Reused mostly as is; the `webkit.messageHandlers` bridge becomes function calls |
| SwiftData (`BookRecord`, `Annotation`) | IndexedDB; same data model and `"i/j/k:offset"` anchors |
| PDFKit | PDF.js with its data files bundled; no scripting engine |
| Keychain for PDF passwords | No equivalent: asked on open, with an optional "Remember on this device" (decision 4) |
| SHA-256 duplicate check | `crypto.subtle.digest` |
| `design/app-icon.svg` | Same file, rendered to PNG by `npm run icons` |

---

## 2. How "no internet" is enforced

1. **The app makes no requests except for its own files.** Page CSP (production builds):
   `default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; form-action 'none'; …`.
   `'wasm-unsafe-eval'` is for PDF.js's WebAssembly image decoders; JavaScript `eval` stays off.
2. **The service worker caches every app file at install** and answers from the cache, so after
   the first visit nothing is fetched. It never handles or forwards a request for another origin.
3. **Book files come only from the service worker**, out of IndexedDB, at `book/<id>/<path>`.
4. **Every book response carries a CSP** that allows only that book's own files (a path-limited
   source, `…/book/<id>/`), inline styles and `data:`; `script-src 'none'`, `connect-src 'none'`,
   `object-src 'none'`, `form-action 'none'`, `base-uri` the book.
5. **The book's JavaScript is stopped by that same CSP** (`script-src 'none'`: script elements,
   inline, external and SVG, `on…` attributes, `javascript:` links, and frames inside the page,
   which inherit or carry the policy), **and the page is sandboxed by it**
   (`sandbox allow-same-origin allow-scripts`): no popups, forms, modals, downloads or navigating
   the app. The sandbox has to allow scripts so that WebKit delivers the page's events to the
   app's listeners (phase 0, finding 6); the CSP still runs none of the book's.
6. **The service worker strips `<meta http-equiv="refresh">` and network-hint `<link>`s**
   (dns-prefetch, preconnect, prefetch, prerender, preload), which some browsers act on outside
   CSP, and sends `X-DNS-Prefetch-Control: off`.
7. **The reader catches every link click** in the frame; a link leaving the book is never followed.
8. **PDF.js** gets its character maps, fonts, colour profile and decoders from the app's own files;
   its JavaScript engine (QuickJS) is not shipped. Web links in PDFs are found and caught (phase 6).
9. **App updates** are fetched only when you tap Update (phase 2). The browser still checks `sw.js`
   on the host now and then; that request carries nothing about you or your books.

---

## 3. Phases

### Phase 0: Setup and risk checks ✅ (done 2026-12-27, including on a real iPhone)

A checks page (`index.html` for now) runs every risky assumption in the browser it's opened in
and shows pass/fail, with a **Copy report** button for sending results from a phone. The Playwright
test runs it in Chromium, desktop WebKit (Safari's engine) and an emulated iPhone, first online,
then offline from the cache, and fails if any request reaches the network for anything but the
local server.

**Results (2026-12-27):** everything passes in all three, online and offline. What it found:

1. **WebKit won't let a service worker control a frame sandboxed without `allow-scripts`.** With
   `<iframe sandbox="allow-same-origin">` the chapter was requested from the server (the preview
   server answered with the app's own page; a static host would 404). Chromium was fine.
   **Fix:** no `sandbox` attribute; the sandbox comes with the response instead
   (`Content-Security-Policy: sandbox allow-same-origin`). WebKit decides on service worker control
   from the attribute, so the frame stays controlled, and the page is still sandboxed: the hostile
   book's inline, external, book-file, `onload`, `onerror` and `javascript:` scripts all stay off.
   Tested alternatives: `blob:` frames aren't controlled in either engine; `srcdoc` is, but parses
   XHTML as HTML.
2. **WebKit can't store Blobs in IndexedDB in private/ephemeral sessions** ("Error preparing
   Blob/File data to be stored in object store"); normal profiles can. **Fix:** books are stored
   as 1 MB ArrayBuffer chunks (`src/storage/db.ts`), which work everywhere and give random access,
   so a large book or PDF never has to be read whole.
3. **Resource timing lists loads the CSP blocked** (Chromium records them, and fires Playwright
   `request` events failed with "csp"), and **iPhone Safari delivered no CSP violation events** in
   the first on-device run. So the in-page check tests the policy by its effect, with nothing
   touching the network: an image, a stylesheet and a page from the app's own site but outside the
   book's folder are added to the hostile page and must not load (polled, not event-driven; the
   same probes do load under a policy that allows them, so the check can fail). The Playwright
   test counts only requests that reach the network layer.
4. **The service worker's cache lookups must ignore `Vary`.** Vite's preview sends `Vary: Origin`,
   module scripts are requested with an `Origin` header, the precache requests weren't, and the
   offline reload in Chromium got no JS or CSS.
6. **On a real iPhone, a script-disabled book page delivers no events at all**, not even to
   listeners the app adds from outside the frame ("Events in the book page reach the app" failed on
   iOS Safari 27.2; desktop WebKit under Playwright does deliver them, so only the device showed
   it). The reader needs those events for link taps, page-turn taps, swipes and selection.
   **Fix:** the CSP sandbox allows scripts (`sandbox allow-same-origin allow-scripts`) and
   `script-src 'none'` blocks every script the book has. The hostile book now also tries an SVG
   script, `ontoggle`, a `srcdoc` frame, a `data:` frame and object, and a framed page of its own
   with scripts; the check looks for a script marker in every frame it can reach, and catches them
   when the policy is weakened. Phase 4 consequence: with scripting "on", `<noscript>` content is
   hidden, so the reader unwraps it.
7. **Confirmed working:** the app page can style the book page, draw Custom Highlight API
   highlights in it (checked by pixel), read the selection (the `selectionchange` event reaches the
   app's listener), and catch link taps before the browser follows them. PDF.js renders, lays out
   its text layer and finds web links, offline. `DecompressionStream("deflate-raw")`,
   `crypto.subtle`, module workers and the Highlight API are present in both engines.

**On a real iPhone (iOS Safari 27.2, 2026-12-27), first run, in a tab:** everything passed with a
5.8 MB, 1,317-file EPUB, except the CSP check, which then relied on violation events and got
none. The page was demonstrably under the CSP (its `sandbox` directive kept every script off), so
the checks were changed: the CSP is now tested by effect (finding 3), and a new check confirms
that events in the book page reach the app's listeners, which the reader's link catching and
selection depend on.

**Second run, from the Home Screen:** persistent storage granted; an 8 MB EPUB stored, served and
shown; the CSP kept out an image, stylesheet and page from outside the book's folder (and again
delivered no violation events); no outside loads. One failure: events (finding 6), now fixed.

**Third run, from the Home Screen, online and then in Airplane Mode (version `61fadebe420f`):**
every check passed in both, including the two done by hand: a tap on the hostile page's external
link was caught and the frame stayed on the book, and a selection in the book page reached the
app through the `selectionchange` event. CSP violation events were now delivered too, which
confirms finding 6: they had been missing for the same reason. The update banner moved the
installed app from `908b90482fd7` to the new version.

### Phase 1: Engine ✅ (done 2026-12-27)

`src/engine/` is a port of the native `EPUBCore`, with no DOM, so the same code runs in the page,
the service worker, Web Workers (phase 5's search) and Node:

| Swift | TypeScript |
|---|---|
| `Book.swift` | `book.ts`: `Book.open(source)`, files, cover, media types, links, locations, whole-book progress, `bodyText`, `search` (async: files are read from IndexedDB on demand) |
| `Container.swift` | `container.ts`: package path, DRM refusal (font obfuscation allowed) |
| `PackageDocument.swift` | `packageDocument.ts`: metadata with EPUB 3 refinements, manifest, spine, cover, reading direction |
| `TOCParser.swift` | `toc.ts`: nav document, then NCX |
| `Href.swift`, `Location.swift`, `BookModel.swift` | `href.ts`, `location.ts`, `model.ts` |
| `Search.swift` | `search.ts` (shared with PDFs later) |
| `XMLTree.swift`, `HTMLEntities.swift` | `xml.ts`, `htmlEntities.ts`: a small strict XML parser (no DOMParser in workers or Node) |
| `ZipArchive.swift`, `EPUBError.swift` | `zip.ts`, `errors.ts` (from phase 0, now with the same error cases) |

Every Swift test was ported (`tests/unit/`: book, path, location, search, XML, ZIP, robustness),
plus new ones. 109 unit tests:
- **Robustness:** 600 randomly damaged copies of the real books (16–27 of each 150 still open and
  are read end to end) and 600 books with damaged XML (468 still open); zip bomb, lying sizes and
  directories; 10,000-deep nesting; entity bombs; external entities; every punctuation character
  as a search query. Nothing throws anything but an `EPUBError`.
- **Text parity** (`tests/e2e/engine-parity.spec.ts`): the engine's body text equals the browser's
  own `document.body.textContent` for every chapter of the four fixture books and nine awkward
  synthetic pages (CRLF, CDATA, entities under an XHTML DOCTYPE, emoji, SVG, MathML), in
  Chromium, WebKit and iPhone emulation. Search offsets depend on this.
- The checks page now opens the book with the engine, compares its text with the frame's, and
  times a whole-book search, so this also runs on the iPhone with real books.

Found while porting: escaping `-` in a regular expression with the `u` flag is a syntax error in
JavaScript, so a search containing a hyphen would have thrown; only regex syntax characters are
escaped now.

Differences from the Swift engine, by design:
- **Entities declared in a book's internal DTD are never expanded** (Foundation's parser expanded
  them, with a bound); they stay as literal text such as `&name;`. Rare in real books, and it makes
  entity bombs impossible rather than bounded.
- **The API is asynchronous**, since files come from IndexedDB.

### Phase 2: App shell and installing ✅ (done 2026-12-27)

- **Preact 11**, with JSX compiled by Vite's own transformer (no plugin, no Babel). The shell is
  20 KB of JavaScript (8 KB compressed).
- **`index.html` is the app** (`src/app/`): a Library tab (an empty state until phase 3) and a
  Settings tab with the running version, **Check for updates**, storage (whether the browser will
  keep the books when space is low, with a hint to add the app to the Home Screen if not, and how
  much is used), a privacy note, and a link to the device checks. Hash routes (`#/settings`), so
  every screen works from a static host and offline.
- **Device checks moved to `checks.html`**, with a link back; both pages are cached for offline use.
- **iPhone layout:** large titles, a bottom tab bar clear of the home indicator, safe-area insets,
  light and dark following the system.
- **Updates** (`src/shell/serviceWorker.ts`, from phase 0): the banner now lives in the app.
  "Check for updates" says "you're offline" from `navigator.onLine` rather than waiting for a fetch
  to fail, because Chromium's offline mode let the worker's update check through.
- **Persistent storage** is requested at startup; Safari grants it to Home Screen apps.
- **Tests:** `tests/e2e/app.spec.ts` (tabs, Settings, update check online and offline, the checks
  link, a cold offline start, no page errors, no outside requests) in Chromium, WebKit and iPhone
  emulation; the update test now drives the app's banner.

### Phase 3: Library ✅ (done 2026-12-27)

- **Adding books** (`src/library/library.ts`, a port of `Library.swift`): the **+** button (the
  Files picker on iPhone, several at a time) and drag-and-drop on a Mac. Each file is
  format-sniffed (extension, then `%PDF-`), hashed with a streaming SHA-256 (`src/engine/sha256.ts`,
  1 MB at a time) to spot duplicates, opened to prove it's readable (the engine for EPUBs, PDF.js
  for PDFs), and only then stored. A file that fails leaves nothing behind. Imports run one at a
  time, so two copies of the same file can't both be added.
- **Metadata and covers:** EPUB title, authors and language; PDF title and author, with the native
  fallback for leftover titles ("Microsoft Word - report.docx" → the tidied file name). Cover
  thumbnails (600 px JPEG) from the EPUB's cover image or page 1 of a PDF, in their own `covers`
  store so listing doesn't load them all; a generated cover (a colour from the title) otherwise.
- **Protected PDFs** (decision 4): the password is asked for at import, with **Remember on this
  device** off by default and a note that a remembered password is stored unencrypted. A wrong
  password asks again; Cancel skips the file.
- **The Library screen:** a grid of cards (cover, PDF badge, title, author, New / progress /
  Finished), search by title or author (ignoring case and accents), sort by Recently Read, Title,
  Author or Date Added (remembered), a details sheet (format, size, date added, progress, password
  remembered) with **Delete Book…** and a confirmation. Dialogs use the platform's `<dialog>`, and
  focus starts on the safe button, never on Delete. Other open tabs update when books change.
- **Storage:** IndexedDB schema 2 adds `books` (indexed by file hash) and `covers`. Deleting a book
  removes its record, cover and every file chunk in one transaction. At startup, records without
  files, stray covers and files left by an interrupted import (after an hour, so another tab's
  import in progress is safe) are tidied away. Unlike the native app, orphan files are removed, not
  re-adopted: on the web they can only come from an import that never finished.
- **Tests:** 142 unit tests, including ports of `LibraryTests` and the import half of `PDFTests` run
  on real files (PDF.js's Node build opens the real PDFs and passwords); new fixtures
  `protected.pdf` (RC4 40-bit, "open sesame") and `Quarterly_Report.pdf` are generated by
  `scripts/make-sample-pdf.mjs`. `tests/e2e/library.spec.ts` adds four books, checks their covers,
  rejects a duplicate, a damaged EPUB and a text file, adds the protected PDF after a cancel and a
  wrong password, searches, sorts, deletes, reloads, and does it all offline with no outside
  requests, in Chromium, WebKit and iPhone emulation; a second test confirms a deleted book leaves
  no record, cover or file chunk behind.
- **Left for phase 6:** describing a PDF at import reads the whole file into memory for PDF.js; the
  reader will read PDFs by range from the stored chunks.

### Phase 4: EPUB reader ✅ (done 2026-12-27)

- **The page script** (`src/reader/page.ts`, `page.css`) is a near line-for-line port of the native
  `reader.js` and `reader.css`: pagination with CSS columns (two pages side by side on wide,
  landscape screens; lines no longer than ~36em), anchors (`"i/j/k:offset"`, the first character on
  screen, found by binary search), restoring the same text after any re-layout, highlights and
  search matches with the Custom Highlight API, selection reporting, keys, wheel, swipes and tap
  zones. It runs in the app's page and works on the book frame's document from outside.
- **The controller** (`src/reader/controller.ts`, from `ReaderModel.swift` and the web-view bridge)
  loads each chapter through the service worker, keeps the frame hidden until the position is
  restored (so a chapter never flashes at page 1), crosses chapter edges both ways, routes in-book
  links (other chapters, or a fragment in this one) through the reader, and blocks links to the web
  with a notice. Reports from a chapter being replaced are ignored, as in the native app.
- **The Reader screen:** Library, the chapter title, **Contents** (the nested table of contents,
  current chapter marked, or the reading order if there's none) and **Aa** (theme swatches, text
  size, font, line spacing, margins, pages or scroll, reset) on top; progress, "Page 3 of 14 · 11
  pages left in chapter", the percentage and previous/next chapter below. The chrome takes the
  page's own colours. Settings (`src/reader/settings.ts`, from `ReaderSettings.swift`) are
  remembered on this device.
- **The place is kept:** the location is saved half a second after it changes and when the page is
  hidden, with whole-book progress and when the book was last opened, which the library's cards and
  "Recently Read" use.
- **Library:** tapping an EPUB opens it; the ⋯ button on each card shows its details (with Read and
  Delete). PDFs keep showing details until phase 6.
- **`<noscript>`:** book pages allow scripts in their sandbox (phase 0, finding 6), so the browser
  hides `<noscript>` content and no CSS can override it. The page script unwraps it in place, so
  it's shown as with scripts off; the text keeps its order, so search offsets still line up.
- **iOS:** the frame's width is pinned (`width: 1px; min-width: 100%`) so iOS Safari can't widen it
  to fit a chapter laid out as columns.
- **Tests:** `tests/e2e/reader.spec.ts` on a synthetic three-chapter book: page turns (taps on
  iPhone, keys elsewhere), both chapter edges, contents, `<noscript>`, an in-book link landing on
  its section, a web link blocked, sepia and larger text keeping the same sentence on screen,
  scroll mode, and the place surviving the library, a reload and going offline, with no outside
  requests; and Alice opening and jumping to Chapter I. Plus ports of `ReaderSettingsTests`.
- **Not carried over:** the native app switches to scrolling while VoiceOver is on; a web page
  can't tell that VoiceOver is running. Scroll mode is in Aa.

### Phase 5: Bookmarks, highlights and search ✅ (done 2026-12-27)

- **Bookmarks** (top bar): bookmark the page on screen; the button shows whether it's bookmarked.
  A bookmark is the page's first character, matched by range, so it stays "on" its page after a
  re-layout moves the page start a little (`bookmarksOnPage`, from `ReaderModel+Annotations.swift`).
- **Highlights** (bottom bar): select text, tap **Highlight**; select inside a highlight and the
  button becomes **Remove Highlight**. Highlights are anchors drawn with the Custom Highlight API,
  so the page's DOM is never changed. The reader keeps the last selection for two seconds, because
  tapping a button outside the book frame can clear it (iOS) just before the button reads it.
- **Search** (bottom bar) runs in a Web Worker (`src/reader/searchWorker.ts`) that opens the stored
  book itself, so a long search never freezes reading; a newer search stops the older one between
  chapters. Results are grouped by chapter with context; choosing one opens its chapter with the
  match marked. The query and results stay while the sheet is closed. Works offline (the worker
  is cached with the app).
- **The navigator sheet** has the native app's four tabs: Contents, Bookmarks, Highlights,
  Search. Bookmarks and highlights are listed in reading order (chapter, %, text, date), and each
  can be opened or deleted.
- **Storage:** IndexedDB schema 3 adds `annotations` (indexed by book). Deleting a book deletes its
  bookmarks and highlights in the same transaction; the startup tidy-up removes any orphans.
- **Bugs found by the new tests, fixed:**
  - jumping within the open chapter (a bookmark, a section link, a search result in the same
    chapter) retired the page's reports, so afterwards page turns weren't saved and selections
    weren't seen. Only loading a new chapter does that now;
  - arrow keys stopped turning pages after tapping one of the reader's buttons;
  - a position saved only on a half-second delay could be lost to a reload or closing the app
    straight after a jump: deliberate jumps are now saved at once, page turns still on a delay.
- **Tests:** ports of `AnnotationTests` (anchor order, bookmarks on the page, chapter highlights,
  highlight/remove), annotation storage and tidying, search stopping early;
  `tests/e2e/annotations.spec.ts` on Alice: bookmark on its page only, listed and opened;
  highlight, remove, highlight again; search grouped by chapter, the match marked on screen, the
  query kept; all of it after an offline reload, with search working offline; deleting from the
  list; deleting the book deleting its annotations; no outside requests.

### Phase 6: PDF reader ✅ (done 2026-12-27)

- **Reading by range:** PDF.js asks for byte ranges (`PDFDataRangeTransport`) and they're read
  from the stored 1 MB chunks, or from the picked file at import, so a PDF is never loaded into
  memory whole (this also fixes phase 3's import, which read the whole file).
- **The page view** (`src/pdf/view.ts`, the counterpart of `PDFKitView.swift`): a page at a time,
  two side by side on wide, landscape screens (turning two at a time), or one long scroll that
  draws only the pages near the screen and lets go of the rest. Pages are drawn at the screen's
  pixel density, capped under iOS Safari's canvas limit. Fit, zoom in and out (panning when
  zoomed), taps on the outer thirds and swipes on iPhone, keys and the wheel elsewhere.
- **Text:** PDF.js's text layer (invisible, selectable text over each page, one span per text
  item) is how selections become character ranges in a page's text (`src/pdf/model.ts`), and how
  highlights and search marks are drawn, with the Custom Highlight API as in EPUBs.
- **Everything the EPUB reader has, for PDFs:** bookmarks per page (titled "Page 9 · Section"),
  highlights stored as the native `PDFAnchor` form (start page and character, end page and
  character), search with the same matching (grouped by page), the navigator sheet. Its Contents
  tab shows the outline, or page thumbnails (drawn as they scroll into view) when there's none.
- **Getting around:** a page slider, "Page X of Y" opening **Go to Page**, the title showing the
  outline section you're in. Links within the document go to their page; **web links** open a
  dialog showing the address, with **Copy Link**, and are never followed.
- **Dark Pages** (decision 1 of the native PDF work, in Aa): `invert(0.89) hue-rotate(180deg)` maps
  white paper and black text exactly to the dark theme's background and text colours, as the
  native colour matrix does; highlights and marks stay in their own colours on top.
- **Passwords** (decision 4): a remembered password opens the PDF straight away; otherwise it's
  asked for, with "Remember on this device", and a password that no longer works is asked again.
- **Found and fixed:** saving the position only half a second after movement stopped meant steady
  movement (a fast reader, or the tests) could put saving off until it was lost. The PDF reader now
  saves deliberate moves at once, like the EPUB reader since phase 5, and every save happens within
  1.5 s of the first unsaved change however busy things are.
- **Tests:** ports of `PDFTests` (progress, highlight overlap) plus page text, anchors and sections;
  a generated 12-page manual (`manual.pdf`: an outline, an internal link, a web link, "lighthouse"
  on two pages); `tests/e2e/pdf-reader.spec.ts`: pages, the internal and web links, Go to Page, the
  slider, the outline, a bookmark, search with the match marked, a highlight and its removal,
  scroll mode and Dark Pages, the place kept offline; two pages on a wide screen; passwords on
  opening (wrong, cancelled, remembered); thumbnails for a PDF without an outline.
- **The intermittent WebKit click failures** (seen in phase 4, again here) were the Mac's display
  going to sleep during long test runs: WebKit stops rendering, so its hit-testing goes stale.
  With the display kept awake (`npm run e2e:mac`) the whole suite passes. Not an app bug.

### Phase 7: Backup, accessibility, release ✅ (done 2026-12-27)

- **Backup** (Settings → Back Up Library): one ZIP file ("PocketBook Backup 2026-12-27.zip") with
  a manifest (every book's record, bookmarks and highlights, the reading settings), every book file
  (stored as is) and every cover. It's written by a worker (`src/library/backupWorker.ts`) straight
  into a file in the origin-private file system, so memory use stays flat however large the
  library is, then offered to the share sheet (Save to Files, AirDrop) or downloaded. Where there's
  no such file system (private browsing), it's made in memory. The ZIP is streamed by
  `src/engine/zipStream.ts` (data descriptors; no ZIP64, so at most 4 GB) and opens in any unzip
  tool. **Remembered PDF passwords aren't included**: a backup may end up in cloud storage, and
  those passwords are stored unencrypted.
- **Restore** (Settings → Restore from Backup…): shows what's in the file first, then merges: a
  book already in the library (same file) is kept, with the backup's bookmarks and highlights added
  and the more recent reading position kept; other books are copied out of the backup as slices
  (never read into memory whole) and checked against the SHA-256 the manifest records, so a
  damaged one is reported and skipped. A backup's book id already used by another book gets a new
  id, and its bookmarks follow. Reading settings are restored. Restoring twice adds nothing twice.
- **Accessibility:** axe (WCAG 2.1 A and AA rules) on every screen and dialog, light and dark
  (`tests/e2e/accessibility.spec.ts`). It found and these were fixed: too little contrast for the
  red Delete text in dark mode and the search-match orange in light mode; book cards whose spoken
  name didn't contain their visible text in order (now built from it, with hidden words between,
  so Voice Control users can say what they see); PDF pages marked as images though they hold links
  (now labelled groups); the zoom button's spoken name missing its visible percentage. Beyond
  axe: the page position is announced after each turn (a web page can't tell VoiceOver is on, to
  switch to scrolling as the native app does), closing a dialog puts focus back on what opened it,
  and Reduce Motion turns off smooth page turns and transitions.
- **Tests:** streaming ZIP and backup/restore unit tests (round trip, merging, id collisions,
  damage, wrong files); `tests/e2e/backup.spec.ts` backs up a library offline and restores it into
  a fresh browser profile (books, a reading position, a bookmark, sepia), checks restoring twice
  and refusing a non-backup, with no outside requests. The worker path (into the origin-private
  file system) runs in Chromium and in a persistent WebKit profile; Playwright's WebKit profiles
  are like private browsing, so its tests run the in-memory path.

**Where it ends:** 180 unit tests and 45 end-to-end runs (Chromium, WebKit, iPhone emulation), all
passing; every flow tested online and offline with no request leaving the machine.

---

## 4. Decisions

Made on 2026-12-27:

1. **Hosting: GitHub Pages**, deployed by `.github/workflows/deploy.yml` on every push to `main`
   (unit tests, then the build). The app lives at `https://<user>.github.io/<repo>/`; it uses
   relative URLs, so the sub-path needs no configuration. Pages can't set response headers, so the
   app's CSP is a `<meta>` tag; the book CSP comes from the service worker, so it's unaffected.
2. **A new app alongside the native one.** `local_epub` stays as it is. Sharing a backup format
   between the two is not planned; it can be revisited in phase 7.
3. **Target browser: Safari** (iPhone Home Screen first, then Mac). WebKit is the reference engine:
   every feature must pass the WebKit and iPhone Playwright projects. Chromium stays in the test
   matrix as a second opinion but is best-effort. In practice:
   - Safari-only gaps don't need workarounds for other browsers (e.g. no File Handling / "Open
     With"; import is the + button and drag-and-drop).
   - The reader's font list can be the native app's (New York, San Francisco, Georgia, Charter,
     Iowan Old Style, Palatino), all of which ship with iOS and macOS.
4. **PDF passwords: "Remember on this device" is allowed.** Phase 6 asks for the password when a
   protected PDF is imported or opened, with a "Remember on this device" switch (off by default).
   A remembered password is kept in IndexedDB with the book's record and deleted with the book.
   It's stored unencrypted: anyone with access to this browser profile could read it. The password
   prompt says so, and Settings gets a "Forget saved PDF passwords" button.
