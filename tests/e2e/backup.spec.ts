// Backing up a library and restoring it on "another device" (a fresh browser profile), offline,
// with no outside requests: the books, a reading position, a bookmark and the reading settings
// come back.

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { watchNetwork } from "./network";

async function ready(page: Page) {
  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
}

test("back up a library offline and restore it into a new browser profile", async ({ browser, page, context }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL!).origin;
  const outside = await watchNetwork(context, origin);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  // --- A library: an EPUB with a bookmark and a reading position, and a PDF.
  await ready(page);
  await page.locator("[data-testid=file-input]").setInputFiles([
    { name: "alice-epub3.epub", mimeType: "application/epub+zip", buffer: readFileSync("tests/fixtures/alice-epub3.epub") },
    { name: "manual.pdf", mimeType: "application/pdf", buffer: readFileSync("tests/fixtures/manual.pdf") },
  ]);
  await expect(page.locator(".book-grid li")).toHaveCount(2, { timeout: 30_000 });
  await page.getByRole("button", { name: /^Alice's Adventures in Wonderland/ }).click();
  await page.getByRole("button", { name: "Contents", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "CHAPTER I. Down the Rabbit-Hole" }).click();
  await expect(page.locator(".reader-title")).toHaveText("CHAPTER I. Down the Rabbit-Hole");
  await page.getByRole("button", { name: "Add bookmark" }).click();
  await page.getByRole("button", { name: "Reading settings" }).click();
  await page.getByRole("dialog").getByText("Sepia", { exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
  await page.getByRole("link", { name: "Library" }).click();

  // --- Back it up, offline.
  await context.setOffline(true);
  await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Back Up Library" }).click();
  const ready_ = page.getByRole("dialog", { name: "Backup Ready" });
  await expect(ready_).toContainText("2 books and 1 bookmark or highlight", { timeout: 30_000 });
  await expect(ready_).toContainText(/PocketBook Backup \d{4}-\d{2}-\d{2}\.zip/);
  const download = page.waitForEvent("download");
  await ready_.getByRole("button", { name: "Download" }).click();
  const saved = testInfo.outputPath("backup.zip");
  await (await download).saveAs(saved);
  await ready_.getByRole("button", { name: "Done" }).click();
  expect(readFileSync(saved).subarray(0, 4).toString("latin1")).toBe("PK\x03\x04");

  // --- "Another device": a fresh browser profile, also offline once the app is installed.
  const other = await browser.newContext({ ...testInfo.project.use, baseURL: testInfo.project.use.baseURL });
  const otherOutside = await watchNetwork(other, origin);
  const fresh = await other.newPage();
  fresh.on("pageerror", (error) => errors.push(error.message));
  await ready(fresh);
  await expect(fresh.getByRole("heading", { name: "No books yet" })).toBeVisible();
  await other.setOffline(true);
  await fresh.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Settings" }).click();
  await fresh.locator("[data-testid=restore-input]").setInputFiles(saved);
  const confirm = fresh.getByRole("dialog", { name: "Restore from Backup?" });
  await expect(confirm).toContainText("2 books and 1 bookmark or highlight");
  await confirm.getByRole("button", { name: "Restore" }).click();
  const done = fresh.getByRole("dialog", { name: "Restore Complete" });
  await expect(done).toContainText("Added 2 books.", { timeout: 30_000 });
  await expect(done).toContainText("Added 1 bookmark or highlight.");
  await expect(done).toContainText("Reading settings restored.");
  await done.getByRole("button", { name: "Done" }).click();

  // --- Everything came back: the books, Alice's place and bookmark, the PDF, sepia.
  await fresh.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Library" }).click();
  await expect(fresh.locator(".book-grid li")).toHaveCount(2);
  await expect(fresh.locator(".book-grid .cover img")).toHaveCount(2);
  await fresh.getByRole("button", { name: /^Alice's Adventures in Wonderland ?, by Lewis Carroll ?, \d+% read$/ }).click();
  await expect(fresh.locator(".reader-title")).toHaveText("CHAPTER I. Down the Rabbit-Hole");
  await expect(fresh.getByRole("button", { name: "Remove bookmark" })).toBeVisible();
  await expect(fresh.locator(".reader")).toHaveCSS("background-color", "rgb(245, 236, 217)");
  await fresh.getByRole("link", { name: "Library" }).click();
  await fresh.getByRole("button", { name: /^The PocketBook Manual/ }).click();
  await expect(fresh.locator("#reader-position")).toHaveText("Page 1 of 12");

  // --- Restoring the same backup again adds nothing twice.
  await fresh.getByRole("link", { name: "Library" }).click();
  await fresh.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Settings" }).click();
  await fresh.locator("[data-testid=restore-input]").setInputFiles(saved);
  await expect(fresh.getByRole("dialog", { name: "Restore from Backup?" })).toContainText("2 already in your library");
  await fresh.getByRole("dialog").getByRole("button", { name: "Restore" }).click();
  await expect(fresh.getByRole("dialog", { name: "Restore Complete" })).toContainText("No new books. 2 books were already in your library.");

  // --- A file that isn't a backup is refused.
  await fresh.getByRole("dialog").getByRole("button", { name: "Done" }).click();
  await fresh.locator("[data-testid=restore-input]").setInputFiles({ name: "notes.zip", mimeType: "application/zip", buffer: Buffer.from("not a zip") });
  await expect(fresh.getByRole("dialog", { name: "Can't Restore" })).toContainText("This file isn't a PocketBook backup.");

  await other.close();
  expect(errors, "page errors").toEqual([]);
  expect([...outside, ...otherOutside], "requests that tried to leave the machine").toEqual([]);
});
