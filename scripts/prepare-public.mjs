// Copies files the app serves but doesn't own into public/ (git-ignored), so `vite build` puts
// them in dist and the service worker caches them for offline use:
//
// - public/pdfjs/: PDF.js's character maps, standard fonts, colour profile and WebAssembly image
//   decoders. Without them some PDFs would make PDF.js try to fetch these at runtime. QuickJS
//   (PDF.js's engine for running a PDF's own JavaScript) is deliberately left out.
// - public/samples/: a test EPUB and PDF for the phase 0 checks page.

import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pdfjs = join(root, "node_modules/pdfjs-dist");
const out = join(root, "public/pdfjs");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(pdfjs, "cmaps"), join(out, "cmaps"), { recursive: true });
cpSync(join(pdfjs, "standard_fonts"), join(out, "standard_fonts"), { recursive: true });
cpSync(join(pdfjs, "iccs"), join(out, "iccs"), { recursive: true });
cpSync(join(pdfjs, "wasm"), join(out, "wasm"), {
  recursive: true,
  filter: (source) => !/quickjs/i.test(source),
});
cpSync(join(pdfjs, "LICENSE"), join(out, "LICENSE"));

const samples = join(root, "public/samples");
rmSync(samples, { recursive: true, force: true });
mkdirSync(samples, { recursive: true });
for (const name of ["alice-epub3.epub", "sample.pdf"]) {
  const source = join(root, "tests/fixtures", name);
  if (!existsSync(source)) throw new Error(`missing ${source} (run: node scripts/make-sample-pdf.mjs)`);
  cpSync(source, join(samples, name));
}
console.log("public/pdfjs and public/samples ready");
