// App updates. A new version's service worker installs in the background (caching every file),
// then waits: it never takes over under an open page by itself. When one is waiting, `onReady`
// is called with a function that switches to it and reloads, for the app to offer as "Update".

export function watchForUpdates(registration: ServiceWorkerRegistration, onReady: (apply: () => void) => void): void {
  const offer = (worker: ServiceWorker) =>
    onReady(() => {
      navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
      worker.postMessage({ type: "skipWaiting" });
    });

  // Only an update if something is already in charge; the first install takes over by itself.
  if (registration.waiting && navigator.serviceWorker.controller) offer(registration.waiting);
  registration.addEventListener("updatefound", () => {
    const installing = registration.installing;
    installing?.addEventListener("statechange", () => {
      if (installing.state === "installed" && navigator.serviceWorker.controller) offer(installing);
    });
  });
  // Ask the host for a newer sw.js now rather than whenever the browser next gets round to it.
  // Offline, this just fails quietly.
  registration.update().catch(() => {});
}

/** The version of the service worker in charge of this page, or null if there's none. */
export function runningVersion(): Promise<string | null> {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => resolve((event.data as { version?: string }).version ?? null);
    worker.postMessage({ type: "version" }, [channel.port2]);
    setTimeout(() => resolve(null), 2000);
  });
}
