// The EPUB reader, end to end, on a synthetic three-chapter book: pages, chapter edges, contents,
// in-book and web links, reading settings (keeping the same text on screen), and the position
// surviving a trip to the library, a reload and going offline, with no outside requests.

import { expect, test, type Page } from "@playwright/test";
import { writeZip } from "../../src/engine/zipWriter";
import { watchNetwork } from "./network";

const WORDS = "the quick brown fox jumps over the lazy dog while a curious reader turns the pages of a long story".split(" ");

function paragraphs(chapter: number, count: number): string {
  return Array.from({ length: count }, (_, i) => {
    const words = Array.from({ length: 60 }, (_, j) => WORDS[(i * 7 + j * 3 + chapter) % WORDS.length]).join(" ");
    return `<p id="c${chapter}p${i}">Chapter ${chapter}, paragraph ${i + 1}: ${words}.</p>`;
  }).join("\n");
}

const chapter = (title: string, body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head>
<body><h1>${title}</h1>${body}</body></html>`;

async function readerTestBook(): Promise<Buffer> {
  const zip = await writeZip([
    { path: "mimetype", data: "application/epub+zip" },
    {
      path: "META-INF/container.xml",
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    {
      path: "OEBPS/content.opf",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">reader-test</dc:identifier><dc:title>Reader Test Book</dc:title><dc:creator>Test Author</dc:creator><dc:language>en</dc:language></metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
<item id="c3" href="c3.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine>
</package>`,
      deflate: true,
    },
    {
      path: "OEBPS/nav.xhtml",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body>
<nav epub:type="toc"><ol>
<li><a href="c1.xhtml">Chapter One</a></li>
<li><a href="c2.xhtml">Chapter Two</a><ol><li><a href="c2.xhtml#second-section">The Second Section</a></li></ol></li>
<li><a href="c3.xhtml">Chapter Three</a></li>
</ol></nav></body></html>`,
      deflate: true,
    },
    {
      path: "OEBPS/c1.xhtml",
      data: chapter(
        "Chapter One",
        `<p><a id="inbook" href="c2.xhtml#second-section">Go to the second section</a> or <a id="web" href="https://example.invalid/page">a website</a>.</p>` +
          paragraphs(1, 40),
      ),
      deflate: true,
    },
    {
      path: "OEBPS/c2.xhtml",
      data: chapter("Chapter Two", paragraphs(2, 25) + `<h2 id="second-section">The Second Section</h2>` + paragraphs(20, 25)),
      deflate: true,
    },
    {
      path: "OEBPS/c3.xhtml",
      data: chapter("Chapter Three", `<noscript><p id="noscript">Shown to readers without scripts.</p></noscript>` + paragraphs(3, 30)),
      deflate: true,
    },
  ]);
  return Buffer.from(zip);
}

const position = (page: Page) => page.locator("#reader-position");
const pageNumber = async (page: Page) => Number(/^Page (\d+) of/.exec((await position(page).textContent()) ?? "")?.[1]);
const pageCount = async (page: Page) => Number(/ of (\d+) ·/.exec((await position(page).textContent()) ?? "")?.[1]);
type TestReader = { state: { location: { anchor?: string } }; isOnScreen(anchor: string): boolean; turn(delta: number): void };
/** The open reader's controller, which the app exposes for these tests. */
const testReader = () => (window as unknown as { __reader: TestReader }).__reader;

async function turn(page: Page, direction: "next" | "previous", touch: boolean) {
  if (touch) {
    const box = (await page.locator(".reader-frame").boundingBox())!;
    await page.touchscreen.tap(box.x + box.width * (direction === "next" ? 0.9 : 0.1), box.y + box.height / 2);
  } else {
    await page.keyboard.press(direction === "next" ? "ArrowRight" : "ArrowLeft");
  }
}

test("reading a book: pages, chapters, contents, links, settings and the saved place", async ({ page, context }, testInfo) => {
  const outside = await watchNetwork(context, new URL(testInfo.project.use.baseURL!).origin);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const touch = testInfo.project.name === "iphone";

  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await page.locator("[data-testid=file-input]").setInputFiles({ name: "reader-test.epub", mimeType: "application/epub+zip", buffer: await readerTestBook() });
  await page.getByRole("button", { name: /^Reader Test Book/ }).click();

  // --- Opens at the first chapter, laid out as pages.
  await expect(page.locator(".reader-title")).toHaveText("Chapter One");
  await expect(position(page)).toHaveText(/^Page 1 of \d+ · \d+ pages left in chapter$/);
  const pages = await pageCount(page);
  expect(pages).toBeGreaterThan(3);
  const frame = page.frameLocator(".reader-frame");
  await expect(frame.locator("h1")).toHaveText("Chapter One");

  // --- Turning pages, by tap on iPhone or the arrow keys.
  await turn(page, "next", touch);
  await expect.poll(() => pageNumber(page)).toBe(2);
  await turn(page, "previous", touch);
  await expect.poll(() => pageNumber(page)).toBe(1);

  // --- Past the last page into chapter 2, and back to chapter 1's last page.
  for (let i = 1; i < pages; i++) await page.evaluate(`(${testReader})().turn(1)`);
  await expect(position(page)).toHaveText(/last page in chapter/);
  await turn(page, "next", touch);
  await expect(page.locator(".reader-title")).toHaveText("Chapter Two");
  await expect(position(page)).toHaveText(/^Page 1 of/);
  await turn(page, "previous", touch);
  await expect(page.locator(".reader-title")).toHaveText("Chapter One");
  await expect(position(page)).toHaveText(new RegExp(`^Page ${pages} of ${pages} · last page in chapter$`));

  // --- Contents.
  await page.getByRole("button", { name: "Contents" }).click();
  const contents = page.getByRole("dialog", { name: "Contents" });
  await expect(contents.getByRole("button", { name: "Chapter One" })).toHaveAttribute("aria-current", "location");
  await contents.getByRole("button", { name: "Chapter Three" }).click();
  await expect(page.locator(".reader-title")).toHaveText("Chapter Three");
  // <noscript> content is shown, as it would be with scripts off.
  await expect(frame.locator("#noscript")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next chapter" })).toBeDisabled();

  // --- A link inside the book goes to its section; a web link is stopped, with a notice.
  await page.getByRole("button", { name: "Previous chapter" }).click();
  await page.getByRole("button", { name: "Previous chapter" }).click();
  await expect(page.locator(".reader-title")).toHaveText("Chapter One");
  await frame.locator("#web").click();
  await expect(page.getByRole("status").filter({ hasText: "Links to websites don't open in PocketBook (example.invalid)." })).toBeVisible();
  await expect(page.locator(".reader-title")).toHaveText("Chapter One");
  await frame.locator("#inbook").click();
  await expect(page.locator(".reader-title")).toHaveText("Chapter Two");
  await expect(frame.locator("#second-section")).toBeInViewport();
  expect(await pageNumber(page)).toBeGreaterThan(1);

  // --- Settings: sepia, and larger text that keeps the same sentence on screen.
  const anchor = (await page.evaluate(`(${testReader})().state.location.anchor`)) as string;
  const before = await pageCount(page);
  await page.getByRole("button", { name: "Reading settings" }).click();
  const sheet = page.getByRole("dialog", { name: "Reading Settings" });
  await sheet.getByText("Sepia").click();
  await sheet.getByRole("button", { name: "Larger text" }).click();
  await sheet.getByRole("button", { name: "Larger text" }).click();
  await expect(sheet).toContainText("130%");
  await sheet.getByRole("button", { name: "Done" }).click();
  // The theme colour is on the page's root; in sepia and dark the body and everything in it are
  // transparent, so a book's own backgrounds can't clash (as in the native app).
  await expect(frame.locator("html")).toHaveCSS("background-color", "rgb(245, 236, 217)");
  await expect(frame.locator("body")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(page.locator(".reader")).toHaveCSS("background-color", "rgb(245, 236, 217)");
  await expect.poll(() => pageCount(page)).toBeGreaterThan(before);
  expect(anchor).toMatch(/^[\d/]+:\d+$/);
  expect(await page.evaluate(`(${testReader})().isOnScreen(${JSON.stringify(anchor)})`)).toBe(true);

  // --- Scroll layout, and back to pages.
  await page.getByRole("button", { name: "Reading settings" }).click();
  await sheet.getByText("Scroll").click();
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(position(page)).toHaveText("Chapter 2 of 3");
  await page.getByRole("button", { name: "Reading settings" }).click();
  await sheet.getByText("Pages").click();
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(position(page)).toHaveText(/^Page \d+ of/);

  // --- The place is kept: back in the library, reopening, a reload, and offline.
  const place = await position(page).textContent();
  await page.getByRole("link", { name: "Library" }).click();
  await expect(page.getByRole("button", { name: /^Reader Test Book ?, by Test Author ?, \d+% read$/ })).toBeVisible();
  await page.getByRole("button", { name: /^Reader Test Book/ }).click();
  await expect(page.locator(".reader-title")).toHaveText("Chapter Two");
  await expect(position(page)).toHaveText(place!);

  await page.reload();
  await expect(position(page)).toHaveText(place!);
  await expect(frame.locator("html")).toHaveCSS("background-color", "rgb(245, 236, 217)"); // settings remembered

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".reader-title")).toHaveText("Chapter Two");
  await expect(position(page)).toHaveText(place!);

  expect(errors, "page errors").toEqual([]);
  expect(outside, "requests that tried to leave the machine").toEqual([]);
});

test("a real book opens at its first linear chapter and the contents jump to Chapter I", async ({ page }) => {
  await page.goto("./");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await page.locator("[data-testid=file-input]").setInputFiles("tests/fixtures/alice-epub3.epub");
  await page.getByRole("button", { name: /^Alice's Adventures in Wonderland/ }).click();
  await expect(position(page)).toHaveText(/^Page 1 of/);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("dialog", { name: "Contents" }).getByRole("button", { name: "CHAPTER I. Down the Rabbit-Hole" }).click();
  await expect(page.locator(".reader-title")).toHaveText("CHAPTER I. Down the Rabbit-Hole");
  await expect(page.frameLocator(".reader-frame").getByText("Alice was beginning to get very tired")).toBeInViewport();
});
