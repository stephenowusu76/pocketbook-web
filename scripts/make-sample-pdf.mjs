// Writes the test PDFs into tests/fixtures/:
//
// - sample.pdf: two pages with real text (Helvetica, not embedded, so PDF.js uses a standard
//   font), a coloured block, and a link to a web address on page 1.
// - protected.pdf: the same kind of document, encrypted with the user password "open sesame"
//   (PDF standard security handler, revision 2: RC4 with a 40-bit key), titled "Secret".
// - Quarterly_Report.pdf: a one-page PDF whose embedded title is the leftover
//   "Microsoft Word - report.docx", so the library falls back to the file name.
//
//   node scripts/make-sample-pdf.mjs

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../tests/fixtures");

function write(name, bytes) {
  writeFileSync(join(fixtures, name), bytes);
  console.log(`wrote tests/fixtures/${name}`);
}

/**
 * A minimal PDF. Objects: 1 catalog, 2 pages, then page objects, the font, page contents, link
 * annotations, the outline, the info dictionary and (with a password) the encryption dictionary.
 *
 * - `links`: [{ page, rect, uri }] for a web link, or [{ page, rect, dest }] for a link to a page.
 *   (`link` is the same, for one.)
 * - `outline`: [{ title, page }], one level.
 */
function makePDF({ title, author, pages, link, links = link ? [link] : [], outline = [], password }) {
  const pageCount = pages.length;
  let next = 3;
  const pageObj = pages.map(() => next++);
  const font = next++;
  const contentObj = pages.map(() => next++);
  const linkObj = links.map(() => next++);
  const outlineRoot = outline.length ? next++ : null;
  const outlineObj = outline.map(() => next++);
  const info = next++;
  const encryptObj = password ? next++ : null;
  const id = createHash("md5").update(`${title}${author ?? ""}${pageCount}`).digest();
  const security = password ? standardSecurity(password, id) : null;

  // Strings and streams are encrypted per object when there's a password.
  const str = (objNum, text) => {
    const bytes = Buffer.from(text, "latin1");
    return security ? `<${security.encrypt(objNum, bytes).toString("hex")}>` : `(${text.replace(/[()\\]/g, "\\$&")})`;
  };
  const stream = (objNum, content) => {
    const bytes = Buffer.from(content, "latin1");
    const body = security ? security.encrypt(objNum, bytes) : bytes;
    return Buffer.concat([Buffer.from(`<< /Length ${body.length} >>\nstream\n`, "latin1"), body, Buffer.from("\nendstream", "latin1")]);
  };
  const destination = (page) => `[${pageObj[page]} 0 R /Fit]`;

  const objects = new Map();
  objects.set(1, `<< /Type /Catalog /Pages 2 0 R${outlineRoot ? ` /Outlines ${outlineRoot} 0 R /PageMode /UseOutlines` : ""} >>`);
  objects.set(2, `<< /Type /Pages /Kids [${pageObj.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageCount} >>`);
  pages.forEach((lines, i) => {
    const mine = links.map((l, j) => (l.page === i ? `${linkObj[j]} 0 R` : null)).filter(Boolean);
    const annots = mine.length ? ` /Annots [${mine.join(" ")}]` : "";
    objects.set(
      pageObj[i],
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contentObj[i]} 0 R${annots} >>`,
    );
    objects.set(contentObj[i], stream(contentObj[i], lines.join("\n")));
  });
  objects.set(font, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  links.forEach((l, j) => {
    const action = l.uri !== undefined ? `/A << /S /URI /URI ${str(linkObj[j], l.uri)} >>` : `/Dest ${destination(l.dest)}`;
    objects.set(linkObj[j], `<< /Type /Annot /Subtype /Link /Rect [${l.rect.join(" ")}] /Border [0 0 0] ${action} >>`);
  });
  if (outlineRoot) {
    objects.set(outlineRoot, `<< /Type /Outlines /First ${outlineObj[0]} 0 R /Last ${outlineObj[outline.length - 1]} 0 R /Count ${outline.length} >>`);
    outline.forEach((entry, k) => {
      const prev = k > 0 ? ` /Prev ${outlineObj[k - 1]} 0 R` : "";
      const nextItem = k < outline.length - 1 ? ` /Next ${outlineObj[k + 1]} 0 R` : "";
      objects.set(outlineObj[k], `<< /Title ${str(outlineObj[k], entry.title)} /Parent ${outlineRoot} 0 R${prev}${nextItem} /Dest ${destination(entry.page)} >>`);
    });
  }
  objects.set(info, `<< /Title ${str(info, title)}${author ? ` /Author ${str(info, author)}` : ""} >>`);
  if (security) objects.set(encryptObj, security.dictionary);

  const parts = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  let size = parts[0].length;
  const offsets = [];
  const count = next - 1;
  for (let n = 1; n <= count; n++) {
    offsets[n] = size;
    const body = objects.get(n);
    const chunk = Buffer.concat([
      Buffer.from(`${n} 0 obj\n`, "latin1"),
      Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"),
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    parts.push(chunk);
    size += chunk.length;
  }
  let tail = `xref\n0 ${count + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= count; n++) tail += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  const hexID = id.toString("hex");
  tail += `trailer\n<< /Size ${count + 1} /Root 1 0 R /Info ${info} 0 R${security ? ` /Encrypt ${encryptObj} 0 R` : ""} /ID [<${hexID}> <${hexID}>] >>\nstartxref\n${size}\n%%EOF\n`;
  parts.push(Buffer.from(tail, "latin1"));
  return Buffer.concat(parts);
}

// MARK: - PDF standard security handler, revision 2 (40-bit RC4)

const PADDING = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");

function standardSecurity(userPassword, id) {
  const pad = (password) => Buffer.concat([Buffer.from(password, "latin1"), PADDING]).subarray(0, 32);
  const md5 = (...parts) => createHash("md5").update(Buffer.concat(parts)).digest();
  const permissions = -4; // everything allowed
  const p = Buffer.alloc(4);
  p.writeInt32LE(permissions);

  // Algorithm 3: the owner entry (owner password = user password here).
  const ownerKey = md5(pad(userPassword)).subarray(0, 5);
  const O = rc4(ownerKey, pad(userPassword));
  // Algorithm 2: the file key.
  const fileKey = md5(pad(userPassword), O, p, id).subarray(0, 5);
  // Algorithm 4: the user entry.
  const U = rc4(fileKey, PADDING);

  return {
    dictionary: `<< /Filter /Standard /V 1 /R 2 /O <${O.toString("hex")}> /U <${U.toString("hex")}> /P ${permissions} >>`,
    // Algorithm 1: each object's key is MD5(file key + object number + generation), 10 bytes.
    encrypt(objNum, bytes) {
      const ref = Buffer.from([objNum & 0xff, (objNum >> 8) & 0xff, (objNum >> 16) & 0xff, 0, 0]);
      return rc4(md5(fileKey, ref).subarray(0, 10), bytes);
    },
  };
}

function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff];
  }
  return out;
}

// MARK: - The fixtures (after the helpers they use)

write(
  "sample.pdf",
  makePDF({
    title: "PocketBook sample PDF",
    author: "PocketBook tests",
    pages: [
      [
        "0.85 0.34 0.23 rg 72 620 200 60 re f",
        "BT /F1 24 Tf 0 0 0 rg 72 720 Td (PocketBook sample PDF) Tj ET",
        "BT /F1 12 Tf 72 700 Td (Page one. The quick brown fox jumps over the lazy dog.) Tj ET",
        "BT /F1 12 Tf 0 0 0.8 rg 72 590 Td (A web link that must never open) Tj ET",
      ],
      ["BT /F1 24 Tf 72 720 Td (Page two) Tj ET"],
    ],
    link: { page: 0, rect: [72, 585, 300, 602], uri: "https://example.invalid/never" },
  }),
);

write(
  "protected.pdf",
  makePDF({
    title: "Secret",
    author: "A. Writer",
    password: "open sesame",
    pages: [
      ["0.17 0.27 0.45 rg 72 560 300 120 re f", "BT /F1 24 Tf 0 0 0 rg 72 720 Td (Secret page one) Tj ET"],
      ["BT /F1 24 Tf 72 720 Td (Secret page two) Tj ET"],
    ],
  }),
);

// A 12-page manual: an outline of three sections, a link from page 1 to page 8, a web link, and
// "lighthouse" on pages 3 and 9 (for search).
const SECTIONS = ["Getting Started", "Everyday Use", "Looking After It"];
const manualPages = Array.from({ length: 12 }, (_, i) => {
  const section = SECTIONS[Math.min(2, Math.floor(i / 4))];
  const lines = [
    `BT /F1 22 Tf 72 720 Td (${section}) Tj ET`,
    `BT /F1 14 Tf 72 690 Td (Manual page ${i + 1} of 12.) Tj ET`,
    ...Array.from({ length: 14 }, (_, j) => `BT /F1 12 Tf 72 ${650 - j * 22} Td (Line ${j + 1} of page ${i + 1}: the quick brown fox jumps over the lazy dog.) Tj ET`),
  ];
  if (i === 2 || i === 8) lines.push("BT /F1 12 Tf 72 300 Td (A lighthouse keeps ships away from the rocks.) Tj ET");
  if (i === 0) {
    lines.push("BT /F1 12 Tf 0 0 0.8 rg 72 260 Td (See page 8 for the care instructions.) Tj ET");
    lines.push("BT /F1 12 Tf 0 0 0.8 rg 72 230 Td (Visit the makers on the web.) Tj ET");
  }
  return lines;
});
write(
  "manual.pdf",
  makePDF({
    title: "The PocketBook Manual",
    author: "PocketBook tests",
    pages: manualPages,
    links: [
      { page: 0, rect: [72, 255, 300, 272], dest: 7 },
      { page: 0, rect: [72, 225, 260, 242], uri: "https://example.invalid/makers" },
    ],
    outline: [
      { title: "Getting Started", page: 0 },
      { title: "Everyday Use", page: 4 },
      { title: "Looking After It", page: 8 },
    ],
  }),
);

write(
  "Quarterly_Report.pdf",
  makePDF({ title: "Microsoft Word - report.docx", pages: [["BT /F1 24 Tf 72 720 Td (Numbers) Tj ET"]] }),
);
