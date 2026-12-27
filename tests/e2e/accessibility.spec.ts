// Accessibility: axe (WCAG 2.1 A and AA rules) on every screen and dialog, in light and dark. The
// book page itself (the book's own content) and the PDF text layer (deliberately invisible text
// over the drawing) aren't the app's, so they're left out.

import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function check(page: Page, where: string, found: string[]) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).exclude(".reader-frame").exclude(".textLayer").analyze();
  for (const violation of results.violations) {
    found.push(`${where}: ${violation.id} (${violation.impact}): ${violation.help} — ${violation.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
  }
}

for (const scheme of ["light", "dark"] as const) {
  test(`every screen and dialog passes axe (${scheme})`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "axe's rules don't depend on the engine; once is enough");
    await page.emulateMedia({ colorScheme: scheme });
    const found: string[] = [];

    await page.goto("./");
    await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
    await expect(page.getByRole("heading", { name: "No books yet" })).toBeVisible();
    await check(page, "library (empty)", found);

    await page.locator("[data-testid=file-input]").setInputFiles([
      { name: "alice-epub3.epub", mimeType: "application/epub+zip", buffer: readFileSync("tests/fixtures/alice-epub3.epub") },
      { name: "manual.pdf", mimeType: "application/pdf", buffer: readFileSync("tests/fixtures/manual.pdf") },
    ]);
    await expect(page.locator(".book-grid li")).toHaveCount(2, { timeout: 30_000 });
    await check(page, "library", found);
    await page.getByRole("button", { name: /^Details for Alice/ }).click();
    await check(page, "book details", found);
    await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();

    await page.locator("[data-testid=file-input]").setInputFiles({ name: "protected.pdf", mimeType: "application/pdf", buffer: readFileSync("tests/fixtures/protected.pdf") });
    await expect(page.getByRole("dialog", { name: "Password Required" })).toBeVisible();
    await check(page, "password prompt", found);
    await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();

    await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Settings" }).click();
    await expect(page.locator("#version")).toHaveText(/\w/);
    await check(page, "settings", found);
    await page.getByRole("button", { name: "Back Up Library" }).click();
    await expect(page.getByRole("dialog", { name: "Backup Ready" })).toBeVisible({ timeout: 30_000 });
    await check(page, "backup ready", found);
    await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();

    // The EPUB reader, its sheets and the settings panel.
    await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Library" }).click();
    await page.getByRole("button", { name: /^Alice's Adventures/ }).click();
    await expect(page.locator("#reader-position")).toHaveText(/Page 1 of/);
    await check(page, "EPUB reader", found);
    await page.getByRole("button", { name: "Contents", exact: true }).click();
    for (const tab of ["Contents", "Bookmarks", "Highlights", "Search"]) {
      await page.getByRole("dialog").getByRole("tab", { name: tab }).click();
      await check(page, `navigator: ${tab}`, found);
    }
    await page.getByRole("dialog").getByPlaceholder("Search in Book").fill("rabbit");
    await page.getByRole("dialog").getByPlaceholder("Search in Book").press("Enter");
    await expect(page.getByRole("dialog").locator(".search-summary")).toBeVisible();
    await check(page, "search results", found);
    await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Reading settings" }).click();
    await check(page, "EPUB settings", found);
    await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();

    // The PDF reader, Go to Page and its settings panel.
    await page.getByRole("link", { name: "Library" }).click();
    await page.getByRole("button", { name: /^The PocketBook Manual/ }).click();
    await expect(page.locator("#reader-position")).toHaveText("Page 1 of 12");
    await check(page, "PDF reader", found);
    await page.locator("#reader-position").click();
    await check(page, "go to page", found);
    await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Reading settings" }).click();
    await check(page, "PDF settings", found);

    expect(found).toEqual([]);
  });
}

test("closing a dialog puts focus back on the button that opened it", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "iphone", "keyboard focus");
  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await page.locator("[data-testid=file-input]").setInputFiles({ name: "a.epub", mimeType: "application/epub+zip", buffer: readFileSync("tests/fixtures/alice-epub3.epub") });
  const details = page.getByRole("button", { name: /^Details for Alice/ });
  await details.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(details).toBeFocused();
});
