// The PDF reader, end to end, on a generated 12-page manual (an outline of three sections, a link
// from page 1 to page 8, a web link, "lighthouse" on pages 3 and 9) and the protected PDF: pages,
// links, Go to Page, the slider, the outline, bookmarks, highlights, search, scroll mode, Dark
// Pages, the place kept offline, and passwords, with no outside requests.

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { watchNetwork } from "./network";

const position = (page: Page) => page.locator("#reader-position");
const drawn = (page: Page, name: string) => page.evaluate(`CSS.highlights.get(${JSON.stringify(name)})?.size ?? 0`);
const marked = (page: Page, name: string) => page.evaluate(`[...(CSS.highlights.get(${JSON.stringify(name)}) ?? [])].map(String)`);

async function add(page: Page, name: string) {
  await page.locator("[data-testid=file-input]").setInputFiles({ name, mimeType: "application/pdf", buffer: readFileSync(`tests/fixtures/${name}`) });
}

async function sheet(page: Page, tab: "Contents" | "Bookmarks" | "Highlights" | "Search") {
  await page.getByRole("button", { name: "Contents", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: tab }).click();
  return dialog;
}

async function turn(page: Page, direction: "next" | "previous", touch: boolean) {
  if (touch) {
    const box = (await page.locator(".pdf-view").boundingBox())!;
    await page.touchscreen.tap(box.x + box.width * (direction === "next" ? 0.9 : 0.1), box.y + box.height / 2);
  } else {
    await page.keyboard.press(direction === "next" ? "ArrowRight" : "ArrowLeft");
  }
}

test("reading a PDF: pages, links, outline, bookmarks, highlights, search, layouts and the saved place", async ({ page, context }, testInfo) => {
  const outside = await watchNetwork(context, new URL(testInfo.project.use.baseURL!).origin);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const touch = testInfo.project.name === "iphone";
  // A portrait window, so one page shows at a time (a wide one shows two: see the next test).
  if (!touch) await page.setViewportSize({ width: 820, height: 1000 });

  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await add(page, "manual.pdf");
  await page.getByRole("button", { name: /^The PocketBook Manual/ }).click();

  // --- Opens at page 1, titled by the outline section.
  await expect(position(page)).toHaveText("Page 1 of 12");
  await expect(page.locator(".reader-title")).toHaveText("Getting Started");
  await expect(page.locator(".pdf-page canvas")).toHaveCount(1);
  await expect(page.locator(".textLayer span", { hasText: "Manual page 1 of 12." })).toHaveCount(1);

  // --- Turning pages.
  await turn(page, "next", touch);
  await expect(position(page)).toHaveText("Page 2 of 12");
  await turn(page, "previous", touch);
  await expect(position(page)).toHaveText("Page 1 of 12");

  // --- A link in the PDF goes to its page; a web link is shown, never opened.
  await page.getByRole("button", { name: "Link", exact: true }).click();
  await expect(position(page)).toHaveText("Page 8 of 12");
  await expect(page.locator(".reader-title")).toHaveText("Everyday Use");
  await page.getByRole("button", { name: "Previous page" }).click(); // back toward page 1
  await page.locator("#reader-position").click();
  let dialog = page.getByRole("dialog", { name: "Go to Page" });
  await dialog.getByPlaceholder("Page").fill("1");
  await dialog.getByRole("button", { name: "Go" }).click();
  await expect(position(page)).toHaveText("Page 1 of 12");
  await page.getByRole("button", { name: "Web link: https://example.invalid/makers" }).click();
  dialog = page.getByRole("dialog", { name: "Web Links Don't Open" });
  await expect(dialog).toContainText("https://example.invalid/makers");
  await dialog.getByRole("button", { name: "OK" }).click();
  await expect(position(page)).toHaveText("Page 1 of 12");

  // --- Go to Page, and the slider.
  await page.locator("#reader-position").click();
  dialog = page.getByRole("dialog", { name: "Go to Page" });
  await dialog.getByPlaceholder("Page").fill("13");
  await expect(dialog.getByRole("button", { name: "Go" })).toBeDisabled();
  await dialog.getByPlaceholder("Page").fill("11");
  await dialog.getByRole("button", { name: "Go" }).click();
  await expect(position(page)).toHaveText("Page 11 of 12");
  await page.locator(".pdf-slider").fill("4");
  await expect(position(page)).toHaveText("Page 5 of 12");

  // --- The outline.
  let panel = await sheet(page, "Contents");
  await expect(panel.locator(".outline-entry")).toHaveText(["Getting Started1", "Everyday Use5", "Looking After It9"]);
  await panel.getByRole("button", { name: /^Looking After It/ }).click();
  await expect(position(page)).toHaveText("Page 9 of 12");

  // --- A bookmark on this page.
  await page.getByRole("button", { name: "Add bookmark" }).click();
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toHaveAttribute("aria-pressed", "true");
  panel = await sheet(page, "Bookmarks");
  await expect(panel.locator(".annotation")).toHaveCount(1);
  await expect(panel.locator(".annotation-chapter")).toHaveText("Page 9 · Looking After It");
  await expect(panel.locator(".annotation-text")).toContainText("Looking After It Manual page 9 of 12.");
  await panel.getByRole("button", { name: "Done" }).click();

  // --- Search: grouped by page, the match marked.
  panel = await sheet(page, "Search");
  await panel.getByPlaceholder("Search in Book").fill("lighthouse");
  await panel.getByPlaceholder("Search in Book").press("Enter");
  await expect(panel.locator(".search-summary")).toHaveText("2 matches");
  await expect(panel.locator(".search-chapter")).toHaveText(["Page 3 · Getting Started", "Page 9 · Looking After It"]);
  await panel.locator(".search-result").first().click();
  await expect(position(page)).toHaveText("Page 3 of 12");
  await expect.poll(() => marked(page, "pdf-search")).toEqual(["lighthouse"]);

  // --- A highlight from a selection; selecting inside it offers removing it.
  const line = page.locator(".textLayer span", { hasText: "Line 3 of page 3:" });
  await line.click({ clickCount: 3 });
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect.poll(() => marked(page, "pdf-highlight")).toEqual(["Line 3 of page 3: the quick brown fox jumps over the lazy dog."]);
  await line.click({ clickCount: 3 });
  await page.getByRole("button", { name: "Remove highlight" }).click();
  await expect.poll(() => drawn(page, "pdf-highlight")).toBe(0);
  await line.click({ clickCount: 3 });
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect.poll(() => drawn(page, "pdf-highlight")).toBe(1);
  panel = await sheet(page, "Highlights");
  await expect(panel.locator(".annotation-text.is-highlight")).toHaveText("Line 3 of page 3: the quick brown fox jumps over the lazy dog.");
  await panel.getByRole("button", { name: "Done" }).click();

  // --- Scroll mode keeps the page; Dark Pages inverts the drawing.
  await page.getByRole("button", { name: "Reading settings" }).click();
  dialog = page.getByRole("dialog", { name: "Reading Settings" });
  await dialog.getByText("Scroll", { exact: true }).click();
  await dialog.getByText("Dark", { exact: true }).click();
  await dialog.getByLabel("Dark Pages").check();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".pdf-page")).toHaveCount(12);
  await expect(position(page)).toHaveText("Page 3 of 12");
  await expect(page.locator(".pdf-page canvas").first()).toHaveCSS("filter", /invert/);
  await page.getByRole("button", { name: "Reading settings" }).click();
  await dialog.getByText("Pages", { exact: true }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".pdf-page")).toHaveCount(1);
  await expect(position(page)).toHaveText("Page 3 of 12");

  // --- The place, bookmark and highlight are kept, offline too.
  await context.setOffline(true);
  await page.reload();
  await expect(position(page)).toHaveText("Page 3 of 12");
  await expect.poll(() => drawn(page, "pdf-highlight")).toBe(1);
  panel = await sheet(page, "Bookmarks");
  await expect(panel.locator(".annotation")).toHaveCount(1);
  await panel.getByRole("button", { name: "Done" }).click();
  await page.getByRole("link", { name: "Library" }).click();
  await expect(page.getByRole("button", { name: /^The PocketBook Manual ?, PDF ?, by PocketBook tests ?, \d+% read$/ })).toBeVisible();

  expect(errors, "page errors").toEqual([]);
  expect(outside, "requests that tried to leave the machine").toEqual([]);
});

test("a wide, landscape window shows two pages side by side and turns two at a time", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "iphone", "a phone is too narrow");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await add(page, "manual.pdf");
  await page.getByRole("button", { name: /^The PocketBook Manual/ }).click();
  await expect(position(page)).toHaveText("Page 1 of 12");
  await expect(page.locator(".pdf-page")).toHaveCount(2);
  await expect(page.locator(".pdf-page").nth(1)).toHaveAttribute("data-page", "1");
  await page.keyboard.press("ArrowRight");
  await expect(position(page)).toHaveText("Page 3 of 12");
  await expect(page.locator(".pdf-page").first()).toHaveAttribute("data-page", "2");
});

test("a protected PDF asks for its password when opened, and remembers it if asked to", async ({ page }) => {
  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await add(page, "protected.pdf");
  let prompt = page.getByRole("dialog", { name: "Password Required" });
  await prompt.getByPlaceholder("Password").fill("open sesame");
  await prompt.getByRole("button", { name: "Add" }).click(); // not remembered
  await page.getByRole("button", { name: /^Secret/ }).click();

  // Opening asks; a wrong password asks again; Cancel goes back to the library.
  prompt = page.getByRole("dialog", { name: "Password Required" });
  await expect(prompt).toContainText("Enter its password to open it.");
  await prompt.getByPlaceholder("Password").fill("guess");
  await prompt.getByRole("button", { name: "Open" }).click();
  prompt = page.getByRole("dialog", { name: "Wrong Password" });
  await prompt.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

  // The right one, remembered: the next time it opens without asking.
  await page.getByRole("button", { name: /^Secret/ }).click();
  prompt = page.getByRole("dialog", { name: "Password Required" });
  await prompt.getByPlaceholder("Password").fill("open sesame");
  await prompt.getByLabel("Remember on this device").check();
  await prompt.getByRole("button", { name: "Open" }).click();
  await expect(position(page)).toHaveText("Page 1 of 2");
  await expect(page.locator(".textLayer span", { hasText: "Secret page one" })).toHaveCount(1);
  await page.getByRole("link", { name: "Library" }).click();
  await page.getByRole("button", { name: /^Secret/ }).click();
  await expect(position(page)).toHaveText("Page 1 of 2");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a PDF without an outline lists its pages as thumbnails", async ({ page }) => {
  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await add(page, "sample.pdf");
  await page.getByRole("button", { name: /^PocketBook sample PDF/ }).click();
  await expect(position(page)).toHaveText("Page 1 of 2");
  const panel = await sheet(page, "Contents");
  const thumbnails = panel.getByRole("list", { name: "Pages" }).locator(".thumbnail");
  await expect(thumbnails).toHaveCount(2);
  await expect.poll(() => panel.locator(".thumbnail canvas").count()).toBe(2);
  await thumbnails.nth(1).click();
  await expect(position(page)).toHaveText("Page 2 of 2");
});
