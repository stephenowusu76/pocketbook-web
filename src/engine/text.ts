// Decoding a book file's bytes to text, as an XML parser would: a byte-order mark wins, then an
// XML declaration's `encoding`, then UTF-8.

/** The text of `bytes`, or null if the declared encoding isn't one the browser knows. */
export function decodeMarkup(bytes: Uint8Array): string | null {
  let label = "utf-8";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) label = "utf-8";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = "utf-16be";
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) label = "utf-16le";
  else {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
    const declared = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1];
    if (declared) label = declared;
  }
  try {
    // TextDecoder strips the BOM.
    return new TextDecoder(label).decode(bytes);
  } catch {
    return null;
  }
}
