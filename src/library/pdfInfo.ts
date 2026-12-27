// Describing a PDF for the library with PDF.js: title, author, page count, first-page cover.
// Shared by the browser (src/library/platform.ts) and the unit tests, which pass in their own way
// of opening a document and no cover renderer.

import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { blobSource, type ByteSource } from "../engine/source";
import type { StoredCover } from "../storage/db";
import { ImportProblem, type PDFInfo } from "./library";

export interface OpenedPDF {
  document: PDFDocumentProxy;
  close(): Promise<void>;
}

export async function readPDFInfo(
  open: (source: ByteSource, password?: string) => Promise<OpenedPDF>,
  file: Blob,
  password: string | undefined,
  renderCover?: (page: PDFPageProxy) => Promise<StoredCover | null>,
): Promise<PDFInfo> {
  let opened: OpenedPDF;
  try {
    // Read by range: the file isn't loaded into memory whole.
    opened = await open(blobSource(file), password || undefined);
  } catch (error) {
    const e = error as { name?: string; code?: number };
    if (e?.name === "PasswordException") throw new ImportProblem(e.code === 2 ? "wrongPassword" : "needsPassword");
    throw new ImportProblem("unreadable");
  }
  try {
    const { document } = opened;
    if (document.numPages === 0) throw new ImportProblem("empty");
    const info = ((await document.getMetadata().catch(() => null))?.info ?? {}) as { Title?: unknown; Author?: unknown };
    const cover = renderCover ? await renderCover(await document.getPage(1)).catch(() => null) : null;
    return {
      title: typeof info.Title === "string" ? info.Title : undefined,
      author: typeof info.Author === "string" ? info.Author : undefined,
      pageCount: document.numPages,
      cover,
    };
  } finally {
    await opened.close().catch(() => {});
  }
}
