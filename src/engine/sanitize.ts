// Removes the few tags in a book page that make the browser reach out on its own, outside the
// reach of Content-Security-Policy:
//
// - <meta http-equiv="refresh" content="0; url=https://…"> navigates the frame away;
// - <link rel="dns-prefetch | preconnect | prefetch | prerender | preload | modulepreload"> can
//   trigger DNS lookups or connections that some browsers don't check against CSP.
//
// CSP and the iframe sandbox are the main defence; this is belt and braces. The markup is only
// re-encoded if something was removed, so ordinary chapters are served byte for byte.

import { decodeMarkup } from "./text";

const TAG = /<(meta|link)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const HINT_RELS = new Set(["dns-prefetch", "preconnect", "prefetch", "prerender", "preload", "modulepreload"]);

export interface Sanitized {
  bytes: Uint8Array;
  /** Set when the markup was rewritten (always as UTF-8). */
  charset?: "utf-8";
  removed: number;
}

export function sanitizeMarkup(bytes: Uint8Array): Sanitized {
  const text = decodeMarkup(bytes);
  if (text === null) return { bytes, removed: 0 };

  let removed = 0;
  const cleaned = text.replace(TAG, (tag, name: string) => {
    const drop = name.toLowerCase() === "meta" ? isRefresh(tag) : isNetworkHint(tag);
    if (drop) removed++;
    return drop ? "" : tag;
  });
  if (removed === 0) return { bytes, removed };
  return { bytes: new TextEncoder().encode(cleaned), charset: "utf-8", removed };
}

function isRefresh(tag: string): boolean {
  return /^refresh$/i.test(attribute(tag, "http-equiv")?.trim() ?? "");
}

function isNetworkHint(tag: string): boolean {
  const rel = attribute(tag, "rel");
  return rel !== undefined && rel.toLowerCase().split(/\s+/).some((token) => HINT_RELS.has(token));
}

function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>/]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}
