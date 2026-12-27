// The service worker, from the page's side: registering it, finding out which version is running,
// and app updates. A new version's worker installs in the background (caching every file), then
// waits: it never takes over under an open page by itself. When one is waiting, `onUpdateReady`
// gets a function that switches to it and reloads, for the app to offer as "Update now".

type OnUpdateReady = (apply: () => void) => void;

let registration: Promise<ServiceWorkerRegistration | null> | undefined;

/** Registers the worker (once) and watches for updates. */
export function registerServiceWorker(onUpdateReady?: OnUpdateReady): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return Promise.resolve(null);
  registration ??= (
    import.meta.env.DEV
      ? navigator.serviceWorker.register("/src/sw.ts", { type: "module", scope: "/" })
      : navigator.serviceWorker.register("./sw.js", { scope: "./" })
  ).catch((error) => {
    console.error("service worker registration failed", error);
    return null;
  });
  void registration.then((r) => r && onUpdateReady && watchForUpdates(r, onUpdateReady));
  return registration;
}

function watchForUpdates(registration: ServiceWorkerRegistration, onReady: OnUpdateReady): void {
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

export type UpdateCheck = "upToDate" | "updateFound" | "offline" | "unavailable";

/** Asks the host for a newer version now. "updateFound": it's downloading or ready, and the
 *  update banner will appear once it's installed. */
export async function checkForUpdates(): Promise<UpdateCheck> {
  const r = await (registration ?? navigator.serviceWorker?.getRegistration());
  if (!r) return "unavailable";
  // Don't trust a fetch to fail offline: some browsers answer a worker's update check from
  // elsewhere. If the device says it's offline, nothing was really checked.
  if (!navigator.onLine) return "offline";
  try {
    await r.update();
  } catch {
    return "offline";
  }
  return r.installing || r.waiting ? "updateFound" : "upToDate";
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
