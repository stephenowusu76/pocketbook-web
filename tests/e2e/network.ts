import type { BrowserContext } from "@playwright/test";

/**
 * Every request for anything but the app's own origin (or localhost) that reaches the network layer
 * is recorded and aborted, so a leak fails the test without reaching a real server. Loads a page's
 * CSP blocks never get this far (Chromium still fires a `request` event for them, failed with "csp").
 */
export async function watchNetwork(context: BrowserContext, appOrigin: string): Promise<string[]> {
  const outside: string[] = [];
  const isLocal = (url: string) =>
    /^(data|blob|about):/.test(url) || ["localhost", "127.0.0.1"].includes(new URL(url).hostname) || new URL(url).origin === appOrigin;
  await context.route(
    (url) => !isLocal(url.href),
    (route) => {
      outside.push(route.request().url());
      return route.abort();
    },
  );
  return outside;
}
