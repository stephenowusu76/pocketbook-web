// Bookmarks, highlights and search in the reader, end to end on a real book: adding, listing,
// going to and removing them; their surviving a reload; search (in its worker) working offline;
// and deleting the book deleting them, with no outside requests.

import { expect, test, type Page } from "@playwright/test";
import { watchNetwork } from "./network";

const frameWindow = "document.querySelector('.reader-frame').contentWindow";
const drawn = (page: Page, name: string) => page.evaluate(`${frameWindow}.CSS.highlights.get(${JSON.stringify(name)})?.size ?? 0`);

async function openSheet(page: Page, tab: "Contents" | "Bookmarks" | "Highlights" | "Search") {
  await page.getByRole("button", { name: "Contents" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("tab", { name: tab }).click();
  return sheet;
}

async function goToChapterOne(page: Page) {
  const sheet = await openSheet(page, "Contents");
  await sheet.getByRole("button", { name: "CHAPTER I. Down the Rabbit-Hole" }).click();
  await expect(page.locator(".reader-title")).toHaveText("CHAPTER I. Down the Rabbit-Hole");
}

test("bookmarks, highlights and search, kept, offline, and deleted with the book", async ({ page, context }, testInfo) => {
  const outside = await watchNetwork(context, new URL(testInfo.project.use.baseURL!).origin);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await page.locator("[data-testid=file-input]").setInputFiles("tests/fixtures/alice-epub3.epub");
  await page.getByRole("button", { name: /^Alice's Adventures in Wonderland/ }).click();
  await goToChapterOne(page);
  const frame = page.frameLocator(".reader-frame");

  // --- A bookmark: on this page only, listed, and taking you back.
  await page.getByRole("button", { name: "Add bookmark" }).click();
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Add bookmark" })).toHaveAttribute("aria-pressed", "false");
  let sheet = await openSheet(page, "Bookmarks");
  const bookmark = sheet.locator(".annotation");
  await expect(bookmark).toHaveCount(1);
  await expect(bookmark).toContainText("CHAPTER I. Down the Rabbit-Hole");
  await expect(bookmark).toContainText("Alice was beginning to get very tired");
  await bookmark.locator(".annotation-go").click();
  await expect(page.locator("#reader-position")).toHaveText(/^Page 1 of/);
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toBeVisible();

  // --- A highlight from a selection; selecting inside it offers removing it.
  const paragraph = frame.locator("p", { hasText: "So she was considering in her own mind" });
  await paragraph.click({ clickCount: 3 });
  await expect(page.getByRole("button", { name: "Highlight", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect.poll(() => drawn(page, "lr-highlight")).toBe(1);
  sheet = await openSheet(page, "Highlights");
  await expect(sheet.locator(".annotation")).toHaveCount(1);
  await expect(sheet.locator(".annotation-text.is-highlight")).toContainText("So she was considering in her own mind");
  await sheet.getByRole("button", { name: "Done" }).click();

  await paragraph.click({ clickCount: 3 });
  await expect(page.getByRole("button", { name: "Remove highlight" })).toBeEnabled();
  await page.getByRole("button", { name: "Remove highlight" }).click();
  await expect.poll(() => drawn(page, "lr-highlight")).toBe(0);
  await paragraph.click({ clickCount: 3 });
  await page.getByRole("button", { name: "Highlight", exact: true }).click(); // and again, to keep
  await expect.poll(() => drawn(page, "lr-highlight")).toBe(1);

  // --- Search, grouped by chapter; a result opens its chapter with the match marked.
  sheet = await openSheet(page, "Search");
  await sheet.getByPlaceholder("Search in Book").fill("White Rabbit");
  await sheet.getByPlaceholder("Search in Book").press("Enter");
  await expect(sheet.locator(".search-summary")).toHaveText("22 matches");
  await expect(sheet.getByRole("region", { name: "CHAPTER IV. The Rabbit Sends in a Little Bill" })).toBeVisible();
  await sheet.getByRole("region", { name: "CHAPTER IV. The Rabbit Sends in a Little Bill" }).locator(".search-result").first().click();
  await expect(page.locator(".reader-title")).toHaveText("CHAPTER IV. The Rabbit Sends in a Little Bill");
  await expect.poll(() => drawn(page, "lr-search")).toBe(1);
  // The marked match is on screen.
  expect(
    await page.evaluate(`(() => {
      const w = ${frameWindow};
      const range = [...w.CSS.highlights.get("lr-search")][0];
      const r = range.getBoundingClientRect();
      return range.toString() + "|" + (r.left >= 0 && r.right <= w.innerWidth && r.top >= 0 && r.bottom <= w.innerHeight);
    })()`),
  ).toBe("White Rabbit|true");
  // The query and results are still there when the sheet is opened again.
  sheet = await openSheet(page, "Search");
  await expect(sheet.getByPlaceholder("Search in Book")).toHaveValue("White Rabbit");
  await expect(sheet.locator(".search-summary")).toHaveText("22 matches");
  await sheet.getByRole("button", { name: "Done" }).click();

  // --- Kept after a reload; search works offline (the worker is cached with the app).
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".reader-title")).toHaveText("CHAPTER IV. The Rabbit Sends in a Little Bill");
  sheet = await openSheet(page, "Bookmarks");
  await expect(sheet.locator(".annotation")).toHaveCount(1);
  await sheet.getByRole("tab", { name: "Highlights" }).click();
  await expect(sheet.locator(".annotation")).toHaveCount(1);
  await sheet.locator(".annotation-go").click();
  await expect(page.locator(".reader-title")).toHaveText("CHAPTER I. Down the Rabbit-Hole");
  await expect.poll(() => drawn(page, "lr-highlight")).toBe(1);
  sheet = await openSheet(page, "Search");
  await sheet.getByPlaceholder("Search in Book").fill("Cheshire Cat");
  await sheet.getByPlaceholder("Search in Book").press("Enter");
  await expect(sheet.locator(".search-summary")).toHaveText(/^\d+ matches$/);
  await sheet.getByRole("tab", { name: "Bookmarks" }).click();

  // --- Deleting from the list.
  await sheet.getByRole("button", { name: /^Delete bookmark/ }).click();
  await expect(sheet.locator(".annotation")).toHaveCount(0);
  await expect(sheet.getByRole("heading", { name: "No Bookmarks" })).toBeVisible();
  await sheet.getByRole("button", { name: "Done" }).click();

  // --- Deleting the book deletes its highlights too.
  await page.getByRole("link", { name: "Library" }).click();
  await page.getByRole("button", { name: /^Details for Alice/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete Book…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete Book" }).click();
  await expect(page.getByRole("heading", { name: "No books yet" })).toBeVisible();
  const left = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const request = indexedDB.open("pocketbook");
        request.onsuccess = () => {
          const count = request.result.transaction("annotations", "readonly").objectStore("annotations").count();
          count.onsuccess = () => {
            request.result.close();
            resolve(count.result);
          };
        };
      }),
  );
  expect(left).toBe(0);

  expect(errors, "page errors").toEqual([]);
  expect(outside, "requests that tried to leave the machine").toEqual([]);
});
