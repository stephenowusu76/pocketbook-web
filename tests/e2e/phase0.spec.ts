// Runs the phase 0 checks page in each browser engine, online and then offline, and fails if any
// request at all goes anywhere but the local server.

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { PNG } from "pngjs";

interface Result {
  id: string;
  group: string;
  title: string;
  status: string;
  detail: string;
}

// May legitimately warn in an automated browser tab.
const MAY_WARN = new Set(["persist"]);

/**
 * Every request for anything but the local server that reaches the network layer is recorded and
 * aborted, so a leak fails the test without reaching a real server. Loads the page's CSP blocks
 * never get this far (Chromium still fires a `request` event for them, failed with "csp").
 */
async function watchNetwork(context: BrowserContext, appOrigin: string): Promise<string[]> {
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

async function waitForWorker(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, { timeout: 30_000 });
}

async function runChecks(page: Page): Promise<Result[]> {
  await page.getByRole("button", { name: /Run/ }).click();
  await page.waitForFunction(() => (window as unknown as { __phase0: { done: boolean } }).__phase0.done, undefined, {
    timeout: 90_000,
  });
  return results(page);
}

function results(page: Page): Promise<Result[]> {
  return page.evaluate(() => [...(window as unknown as { __phase0: { results: Map<string, Result> } }).__phase0.results.values()]);
}

function report(results: Result[]): string {
  return results.map((r) => `[${r.status}] ${r.group} / ${r.title} — ${r.detail}`).join("\n");
}

function expectAllGood(results: Result[], interactive: boolean) {
  const bad = results.filter((r) => {
    if (r.status === "pass" || r.status === "info") return false;
    if (r.status === "warn" && MAY_WARN.has(r.id)) return false;
    if (r.status === "waiting" && !interactive) return false;
    return true;
  });
  expect(bad, report(results)).toEqual([]);
}

/** Pixels close to the yellow the highlight check paints. */
function countHighlightPixels(png: Buffer): number {
  const image = PNG.sync.read(png);
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b] = [image.data[i], image.data[i + 1], image.data[i + 2]];
    if (r > 235 && g > 195 && g < 230 && b < 60) count++;
  }
  return count;
}

test("phase 0 checks pass online, then offline, with no outside requests", async ({ page, context }, testInfo) => {
  // The app's own host (localhost, or the deployed site with PB_URL) is the only one allowed.
  const outside = await watchNetwork(context, new URL(testInfo.project.use.baseURL!).origin);

  // --- Online, first visit: the worker installs and caches the app.
  await page.goto("./");
  await waitForWorker(page);
  let online = await runChecks(page);

  // The highlight is really drawn, not just registered. (Before the selection step, whose blue
  // would cover it.)
  const shot = await page.locator("#book-area iframe").screenshot();
  await testInfo.attach("book frame", { body: shot, contentType: "image/png" });
  expect(countHighlightPixels(shot), "yellow highlight pixels in the book frame").toBeGreaterThan(50);

  // The two checks that need a person: tap the external link, select some text.
  const hostile = page.frameLocator("#hostile-area iframe");
  if (testInfo.project.name === "iphone") await hostile.locator("#leave").tap();
  else await hostile.locator("#leave").click();
  const book = page.frameLocator("#book-area iframe");
  await book.locator("p").filter({ hasText: /\w{4,}/ }).first().click({ clickCount: 3 });
  await expect
    .poll(async () => (await results(page)).filter((r) => r.status === "waiting").map((r) => r.id), { timeout: 10_000 })
    .toEqual([]);
  online = await results(page);
  await testInfo.attach("online report", { body: report(online), contentType: "text/plain" });
  expectAllGood(online, true);

  // --- Offline: reload from the cache and run everything again.
  await context.setOffline(true);
  await page.reload();
  await waitForWorker(page);
  const offline = await runChecks(page);
  await testInfo.attach("offline report", { body: report(offline), contentType: "text/plain" });
  expectAllGood(offline, false);
  expect(offline.find((r) => r.id === "online")?.detail).toBe("Offline.");

  expect(outside, "requests that tried to leave the machine").toEqual([]);
});
