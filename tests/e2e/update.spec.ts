// The app shell: a new version is downloaded in the background, offered with "Update now", and only switched to
// when that's tapped. Simulated by rewriting the local build's sw.js under a different version.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

test("a new version waits, is offered, and is applied by Update now", async ({ page }) => {
  test.skip(!!process.env.PB_URL, "needs the local build");
  const swPath = resolve(import.meta.dirname, "../../dist/sw.js");
  const original = readFileSync(swPath, "utf8");

  await page.goto("./#/settings");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  const versionLine = page.locator("#version");
  await expect(versionLine).toHaveText(/^[0-9a-f]{12}$/);
  const before = (await versionLine.textContent())!;
  const banner = page.getByRole("status").filter({ hasText: "A new version of PocketBook is ready." });
  await expect(banner).toHaveCount(0);

  try {
    writeFileSync(swPath, original.replaceAll(before, "feedfacecafe"));
    await page.reload(); // the page asks the host for a newer sw.js on every load

    await expect(banner).toBeVisible({ timeout: 30_000 });
    // The new version has installed, but the old one stays in charge until asked.
    await expect(versionLine).toHaveText(before);

    await page.getByRole("button", { name: "Update now" }).click();
    await expect(versionLine).toHaveText("feedfacecafe", { timeout: 30_000 });
    await expect(banner).toHaveCount(0);
  } finally {
    writeFileSync(swPath, original);
  }
});
