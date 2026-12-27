// Writes tests/fixtures/sample.pdf: two pages with real text (Helvetica, not embedded, so PDF.js
// has to use a standard font), a coloured block, and a link to a web address on page 1.
//
//   node scripts/make-sample-pdf.mjs

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "../tests/fixtures/sample.pdf");

const page1 = [
  "0.85 0.34 0.23 rg 72 620 200 60 re f",
  "BT /F1 24 Tf 0 0 0 rg 72 720 Td (PocketBook sample PDF) Tj ET",
  "BT /F1 12 Tf 72 700 Td (Page one. The quick brown fox jumps over the lazy dog.) Tj ET",
  "BT /F1 12 Tf 0 0 0.8 rg 72 590 Td (A web link that must never open) Tj ET",
].join("\n");
const page2 = "BT /F1 24 Tf 72 720 Td (Page two) Tj ET";

const objects = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R /Annots [8 0 R] >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  stream(page1),
  stream(page2),
  "<< /Type /Annot /Subtype /Link /Rect [72 585 300 602] /Border [0 0 0] /A << /S /URI /URI (https://example.invalid/never) >> >>",
  "<< /Title (PocketBook sample PDF) /Author (PocketBook tests) >>",
];

let pdf = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
const offsets = [];
objects.forEach((body, i) => {
  offsets.push(Buffer.byteLength(pdf, "latin1"));
  pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
});
const xref = Buffer.byteLength(pdf, "latin1");
pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 9 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

writeFileSync(out, Buffer.from(pdf, "latin1"));
console.log(`wrote ${out}`);

function stream(content) {
  return `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`;
}
