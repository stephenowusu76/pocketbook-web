// PDF.js, loaded on first use and pointed at the copies of its data files that ship with the app
// (public/pdfjs, cached by the service worker). It never fetches anything from elsewhere and
// doesn't run a PDF's own JavaScript: the scripting engine isn't part of the app.

import workerURL from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";

export type PDFJS = typeof import("pdfjs-dist");

let loading: Promise<PDFJS> | undefined;

export function loadPDFJS(): Promise<PDFJS> {
  loading ??= import("pdfjs-dist").then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = workerURL;
    return pdfjs;
  });
  return loading;
}

export interface OpenPDF {
  document: PDFDocumentProxy;
  /** Frees the document and stops its worker. */
  close(): Promise<void>;
}

export async function openPDF(data: Uint8Array, password?: string): Promise<OpenPDF> {
  const pdfjs = await loadPDFJS();
  const base = new URL("pdfjs/", document.baseURI).href;
  const task = pdfjs.getDocument({
    data,
    password,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
    enableXfa: false,
    stopAtErrors: false,
  });
  return { document: await task.promise, close: () => task.destroy() };
}
