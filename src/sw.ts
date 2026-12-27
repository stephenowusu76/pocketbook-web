// The service worker. Two jobs:
//
// 1. Keep the whole app in a cache so it opens and works with no connection. The build lists
//    every file to cache (`__PB_PRECACHE__`); after install the app never needs the network.
// 2. Serve book files at `book/<id>/<path>` from the copy stored in IndexedDB (see BookServer).
//
// In development (`npm run dev`) there is no precache list: app files come from Vite as usual and
// only book files are served here.

import { BookServer } from "./engine/bookServer";
import { getFile } from "./storage/db";

declare const self: ServiceWorkerGlobalScope;
declare const __PB_PRECACHE__: string[] | undefined;
declare const __PB_VERSION__: string | undefined;

const precache: string[] | null = typeof __PB_PRECACHE__ !== "undefined" ? __PB_PRECACHE__ : null;
const version = typeof __PB_VERSION__ !== "undefined" ? __PB_VERSION__ : "dev";
const CACHE_PREFIX = "pocketbook-app-";
const CACHE = CACHE_PREFIX + version;

const books = new BookServer(self.registration.scope, getFile);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      if (precache) {
        const cache = await caches.open(CACHE);
        // `reload` skips the HTTP cache, so a new version never mixes in stale files.
        await cache.addAll(precache.map((path) => new Request(new URL(path, self.registration.scope), { cache: "reload" })));
      }
      // The first install takes over straight away. Later updates wait to be asked (phase 2 adds
      // the "Update" button), so a new version is never swapped in under an open book.
      if (!self.registration.active) await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(CACHE_PREFIX) && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Never handled, never forwarded: anything off this origin is left to the CSP to block.
  if (url.origin !== self.location.origin) return;

  if (books.matches(url)) {
    event.respondWith(books.respond(url));
    return;
  }
  if (event.request.method !== "GET" || !precache) return;
  event.respondWith(fromCache(event.request));
});

async function fromCache(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE);
  // ignoreVary: hosts send Vary headers (Vite's preview sends `Vary: Origin`), and module scripts
  // are requested with an Origin header the precache requests didn't have. These are static files,
  // so the variants are identical.
  const hit = await cache.match(request, { ignoreSearch: true, ignoreVary: true });
  if (hit) return hit;
  if (request.mode === "navigate") {
    const shell = await cache.match(new URL("index.html", self.registration.scope), { ignoreVary: true });
    if (shell) return shell;
  }
  return fetch(request);
}

type Message = { type: "version" } | { type: "forget"; id: string } | { type: "skipWaiting" };

self.addEventListener("message", (event) => {
  const message = event.data as Message;
  switch (message?.type) {
    case "version":
      event.ports[0]?.postMessage({ version, precached: precache?.length ?? 0 });
      break;
    case "forget":
      books.forget(message.id);
      break;
    case "skipWaiting":
      void self.skipWaiting();
      break;
  }
});
