// The frame a book page is shown in.
//
// Pages are loaded from `book/<id>/<path>`, which the service worker serves from IndexedDB with a
// CSP (see bookContentSecurityPolicy) that:
// - runs none of the book's JavaScript (`script-src 'none'`: inline, external, SVG, event-handler
//   attributes, javascript: links);
// - sandboxes the page (`sandbox allow-same-origin allow-scripts`): it can't open windows, submit
//   forms or navigate the app. Scripts are allowed by the sandbox only so that WebKit delivers the
//   page's events to the app's listeners; the CSP still blocks every script the book has;
// - allows only that book's own files, so nothing is loaded from anywhere else.
//
// The frame deliberately has no `sandbox` attribute. WebKit doesn't let a service worker control
// a frame sandboxed without `allow-scripts`, so its pages would be requested from the server
// instead (phase 0 finding). The sandbox arrives with the response instead, which every browser
// applies to the document.
//
// Staying same-origin lets the app's reader code, which runs in this page, reach into the frame's
// document: the web counterpart of the native app's WebKit "client content world".

export function createBookFrame(title = "Book page"): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("title", title);
  // The frame isn't allowed any powerful features, whatever the book asks for.
  frame.setAttribute("allow", "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; usb 'none'");
  return frame;
}

/** Loads `url` into the frame and resolves with its document once it has loaded. */
export function loadInFrame(frame: HTMLIFrameElement, url: string, timeoutMs = 10_000): Promise<Document> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      frame.removeEventListener("load", onLoad);
      reject(new Error(`timed out loading ${url}`));
    }, timeoutMs);
    function onLoad() {
      clearTimeout(timer);
      frame.removeEventListener("load", onLoad);
      const doc = frame.contentDocument;
      if (doc) resolve(doc);
      else reject(new Error("the frame's document isn't reachable (not same-origin)"));
    }
    frame.addEventListener("load", onLoad);
    frame.src = url;
  });
}

/**
 * Stops links in the frame from leaving the book. The app's reader decides what a link does; the
 * browser never follows it. Returns a function that removes the guard.
 */
export function guardLinks(doc: Document, bookBase: string, onBlocked: (href: string) => void): () => void {
  const listener = (event: MouseEvent) => {
    const link = (event.target as Element | null)?.closest?.("a[href], area[href]");
    if (!link) return;
    const href = (link as HTMLAnchorElement).href;
    if (!href.startsWith(bookBase)) {
      event.preventDefault();
      event.stopPropagation();
      onBlocked(href);
    }
  };
  doc.addEventListener("click", listener, true);
  return () => doc.removeEventListener("click", listener, true);
}
