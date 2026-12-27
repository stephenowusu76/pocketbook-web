// PDF.js, loaded on first use and pointed at the copies of its data files that ship with the app
// (public/pdfjs, cached by the service worker). It never fetches anything from elsewhere and
// doesn't run a PDF's own JavaScript: the scripting engine isn't part of the app.
//
// Documents are read by range: PDF.js asks for the byte ranges it needs and they're read from the
// stored file's chunks (or a picked file), so a large PDF is never loaded into memory whole.

import workerURL from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { toSource, type ByteSource } from "../engine/source";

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

/** Ranges PDF.js asks for are read in pieces of this size. */
const RANGE_CHUNK = 256 * 1024;

export async function openPDF(input: ByteSource | Blob | Uint8Array, password?: string): Promise<OpenPDF> {
  const pdfjs = await loadPDFJS();
  const source = toSource(input);
  const base = new URL("pdfjs/", document.baseURI).href;

  const transport = new pdfjs.PDFDataRangeTransport(source.size, null);
  transport.requestDataRange = (begin: number, end: number) => {
    void source.read(begin, end).then(
      (bytes) => transport.onDataRange(begin, bytes.slice()), // a copy: PDF.js may transfer it to its worker
      (error) => console.error("couldn't read the PDF", error),
    );
  };

  const task = pdfjs.getDocument({
    range: transport,
    rangeChunkSize: RANGE_CHUNK,
    disableAutoFetch: true,
    disableStream: true,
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
