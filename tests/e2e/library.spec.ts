// The library, end to end: adding EPUBs and PDFs (covers, duplicates, damaged files, a protected
// PDF and its password), searching, sorting, details, deleting, and all of it surviving a reload
// and working offline, with no outside requests.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { watchNetwork } from "./network";

const fixtures = join(import.meta.dirname, "../fixtures");
const fixture = (name: string) => join(fixtures, name);
const titles = (page: Page) => page.locator(".book-grid .book-title").allTextContents();

type Payload = { name: string; mimeType: string; buffer: Buffer };

/** Paths become in-memory files: Playwright won't mix the two in one call. */
async function addFiles(page: Page, files: (string | Payload)[]) {
  const payloads = files.map((file): Payload => {
    if (typeof file !== "string") return file;
    const name = file.split("/").pop()!;
    return { name, mimeType: name.endsWith(".pdf") ? "application/pdf" : "application/epub+zip", buffer: readFileSync(file) };
  });
  await page.locator("[data-testid=file-input]").setInputFiles(payloads);
}

test("adding, finding, sorting and deleting books, online and offline", async ({ page, context }, testInfo) => {
  const outside = await watchNetwork(context, new URL(testInfo.project.use.baseURL!).origin);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await expect(page.getByRole("heading", { name: "No books yet" })).toBeVisible();

  // --- Add two EPUBs and two PDFs at once.
  await addFiles(page, [
    fixture("alice-epub3.epub"),
    fixture("frankenstein-epub3.epub"),
    fixture("sample.pdf"),
    fixture("Quarterly_Report.pdf"),
  ]);
  await expect(page.locator(".book-grid li")).toHaveCount(4, { timeout: 30_000 });
  await expect(page.locator(".import-status")).toHaveCount(0);
  expect((await titles(page)).sort()).toEqual(
    [
      "Alice's Adventures in Wonderland",
      "Frankenstein; or, The modern Prometheus",
      "PocketBook sample PDF",
      "Quarterly Report", // the PDF's leftover title "Microsoft Word - report.docx" fell back to the file name
    ].sort(),
  );
  // Every cover is a real image: two from the EPUBs, two drawn from page 1 of the PDFs.
  await expect
    .poll(() => page.locator(".book-grid .cover img").evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length))
    .toBe(4);
  await expect(page.locator(".book-grid .pdf-badge")).toHaveCount(2);
  await expect(page.locator(".book-grid .status-new")).toHaveCount(4);
  await expect(page.getByRole("button", { name: /^Alice's Adventures in Wonderland ?, by Lewis Carroll ?, New$/ })).toBeVisible();

  // --- The same file again, a damaged EPUB and a file that isn't a book: nothing new is added.
  await addFiles(page, [
    fixture("alice-epub3.epub"),
    { name: "broken.epub", mimeType: "application/epub+zip", buffer: Buffer.from("this is not a zip") },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") },
  ]);
  const report = page.getByRole("dialog", { name: "Some Books Weren't Added" });
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report).toContainText("“Alice's Adventures in Wonderland” is already in your library.");
  await expect(report).toContainText("“broken.epub” wasn't added. This file isn't a valid EPUB (it isn't a ZIP archive).");
  await expect(report).toContainText("“notes.txt” wasn't added. Only EPUB and PDF files can be added.");
  await report.getByRole("button", { name: "OK" }).click();
  await expect(page.locator(".book-grid li")).toHaveCount(4);

  // --- A protected PDF: cancelling skips it; a wrong password asks again; the right one adds it.
  await addFiles(page, [fixture("protected.pdf")]);
  let prompt = page.getByRole("dialog", { name: "Password Required" });
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await prompt.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".import-status")).toHaveCount(0);
  await expect(page.locator(".book-grid li")).toHaveCount(4);

  await addFiles(page, [fixture("protected.pdf")]);
  prompt = page.getByRole("dialog", { name: "Password Required" });
  await prompt.getByPlaceholder("Password").fill("guess");
  await prompt.getByRole("button", { name: "Add" }).click();
  prompt = page.getByRole("dialog", { name: "Wrong Password" });
  await expect(prompt).toContainText("That password didn't open “protected.pdf”.");
  await prompt.getByPlaceholder("Password").fill("open sesame");
  await prompt.getByLabel("Remember on this device").check();
  await prompt.getByRole("button", { name: "Add" }).click();
  await expect(page.locator(".book-grid li")).toHaveCount(5, { timeout: 30_000 });

  // --- Search, then sort.
  const search = page.getByPlaceholder("Title or Author");
  await search.fill("frank");
  expect(await titles(page)).toEqual(["Frankenstein; or, The modern Prometheus"]);
  await search.fill("CARROLL");
  expect(await titles(page)).toEqual(["Alice's Adventures in Wonderland"]);
  await search.fill("zzz");
  await expect(page.getByRole("heading", { name: "No results for “zzz”" })).toBeVisible();
  await search.fill("");
  await page.getByLabel("Sort by").selectOption("title");
  expect(await titles(page)).toEqual([
    "Alice's Adventures in Wonderland",
    "Frankenstein; or, The modern Prometheus",
    "PocketBook sample PDF",
    "Quarterly Report",
    "Secret",
  ]);

  // --- Details (the ⋯ button), and deleting with a confirmation.
  await expect(page.getByRole("button", { name: /^Secret ?, PDF ?, by A\. Writer ?, New$/ })).toBeVisible();
  await page.getByRole("button", { name: "Details for Secret" }).click();
  const details = page.getByRole("dialog", { name: "Secret" });
  await expect(details).toContainText("PDF");
  await expect(details).toContainText("Remembered on this device");
  await expect(details.getByRole("button", { name: "Done" })).toBeFocused();
  await details.getByRole("button", { name: "Done" }).click();

  await page.getByRole("button", { name: /^Details for Frankenstein/ }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Read" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Delete Book…" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete “Frankenstein; or, The modern Prometheus”?" });
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Delete Book" }).click();
  await expect(page.locator(".book-grid li")).toHaveCount(4);
  expect(await titles(page)).not.toContain("Frankenstein; or, The modern Prometheus");

  // --- It all survives a reload, keeps the sort, and works offline.
  const expected = ["Alice's Adventures in Wonderland", "PocketBook sample PDF", "Quarterly Report", "Secret"];
  await page.reload();
  await expect(page.locator(".book-grid li")).toHaveCount(4);
  expect(await titles(page)).toEqual(expected);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".book-grid li")).toHaveCount(4);
  expect(await titles(page)).toEqual(expected);
  await expect
    .poll(() => page.locator(".book-grid .cover img").evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length))
    .toBe(4);

  expect(errors, "page errors").toEqual([]);
  expect(outside, "requests that tried to leave the machine").toEqual([]);
});

test("a book file is stored once and the file left behind by a deleted book is gone", async ({ page }) => {
  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await addFiles(page, [fixture("time-machine-epub3.epub")]);
  await expect(page.locator(".book-grid li")).toHaveCount(1, { timeout: 30_000 });

  const stores = () =>
    page.evaluate(
      () =>
        new Promise<Record<string, number>>((resolve) => {
          const request = indexedDB.open("pocketbook");
          request.onsuccess = () => {
            const db = request.result;
            const names = ["books", "files", "covers", "chunks"];
            const transaction = db.transaction(names, "readonly");
            const counts: Record<string, number> = {};
            let pending = names.length;
            for (const name of names) {
              const count = transaction.objectStore(name).count();
              count.onsuccess = () => {
                counts[name] = count.result;
                if (--pending === 0) {
                  db.close();
                  resolve(counts);
                }
              };
            }
          };
        }),
    );
  const size = readFileSync(fixture("time-machine-epub3.epub")).length;
  expect(await stores()).toEqual({ books: 1, files: 1, covers: 1, chunks: Math.ceil(size / (1024 * 1024)) });

  await page.getByRole("button", { name: /^Details for The Time Machine/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete Book…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete Book" }).click();
  await expect(page.getByRole("heading", { name: "No books yet" })).toBeVisible();
  expect(await stores()).toEqual({ books: 0, files: 0, covers: 0, chunks: 0 });
});
