// The browser's side of importing: cover thumbnails drawn on a canvas, and PDFs described with
// PDF.js (loaded only when a PDF is added).

import type { PDFPageProxy } from "pdfjs-dist";
import type { StoredCover } from "../storage/db";
import type { Platform } from "./library";
import { readPDFInfo } from "./pdfInfo";

/** Longest side of a cover thumbnail, in pixels (as in the native app). */
const COVER_SIZE = 600;

export const browserPlatform: Platform = {
  async readPDF(file, password) {
    const { openPDF } = await import("../pdf/pdfjs");
    return readPDFInfo((source, pw) => openPDF(source, pw), file, password, renderPDFCover);
  },
  makeThumbnail,
};

/** Downscales an image (JPEG, PNG, GIF, WebP, SVG…) so its longest side is at most 600 px, as JPEG. */
async function makeThumbnail(bytes: Uint8Array, type: string): Promise<StoredCover | null> {
  try {
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
    const image = await decode(blob);
    const width = "naturalWidth" in image ? image.naturalWidth : image.width;
    const height = "naturalHeight" in image ? image.naturalHeight : image.height;
    if (!width || !height) return null;
    const scale = Math.min(1, COVER_SIZE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff"; // transparent PNGs get a white page, not black
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    if ("close" in image) image.close();
    return await canvasToJPEG(canvas);
  } catch {
    return null;
  }
}

async function decode(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(blob);
  } catch {
    // SVG (and some older formats) can't be decoded by createImageBitmap: use an <img>.
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** Page 1, drawn on white with its longest side 600 px. */
async function renderPDFCover(page: PDFPageProxy): Promise<StoredCover | null> {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: COVER_SIZE / Math.max(base.width, base.height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport }).promise;
  return canvasToJPEG(canvas);
}

function canvasToJPEG(canvas: HTMLCanvasElement): Promise<StoredCover | null> {
  return new Promise((resolve) =>
    canvas.toBlob(
      (blob) => {
        if (!blob) resolve(null);
        else void blob.arrayBuffer().then((bytes) => resolve({ bytes, type: "image/jpeg" }), () => resolve(null));
      },
      "image/jpeg",
      0.8,
    ),
  );
}
