// Full-text search. Port of the native app's EPUBCore/Search.swift; PDFs use the same matching.
//
// Offsets are in UTF-16 code units, which is what JavaScript strings index by, so they point
// straight into a browser's `document.body.textContent`.

/** One match of a full-text search. */
export interface SearchResult {
  /** Spine item (EPUB) or page index (PDF) the match is in. */
  readonly spineIndex: number;
  /** Where the match starts in the section's text, in UTF-16 code units. */
  readonly offset: number;
  /** Length of the match in UTF-16 code units. */
  readonly length: number;
  /** Which match this is within its section, counting from 0 (a fallback way to find it). */
  readonly occurrence: number;
  /** Fraction of the way through the section, 0…1. */
  readonly progression: number;
  /** Context around the match, whitespace collapsed: `before` + `match` + `after`. */
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

/** A stable id for a result. */
export function searchResultID(result: SearchResult): string {
  return `${result.spineIndex}:${result.offset}`;
}

/** The query as a regular expression: literal words separated by `\s+`, case-insensitive.
 *  Null for a blank query. */
export function searchPattern(query: string): RegExp | null {
  const words = query
    .split(/\s+/)
    .filter(Boolean)
    // Only regex syntax characters: with the `u` flag, escaping anything else (like "-") is an error.
    .map((word) => word.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
  if (!words.length) return null;
  return new RegExp(words.join("\\s+"), "giu");
}

/** Up to `limit` matches of `pattern` in one section's `text`, with their context. `progression`
 *  places a match (by its offset) within the section. */
export function searchText(
  pattern: RegExp,
  text: string,
  spineIndex: number,
  limit: number,
  progression: (offset: number) => number,
): SearchResult[] {
  const results: SearchResult[] = [];
  const regex = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  for (let match = regex.exec(text); match && results.length < limit; match = regex.exec(text)) {
    if (match[0].length === 0) {
      regex.lastIndex++;
      continue;
    }
    const start = match.index;
    const end = start + match[0].length;
    results.push({
      spineIndex,
      offset: start,
      length: match[0].length,
      occurrence: results.length,
      progression: progression(start),
      before: context(text, Math.max(0, start - 50), start, "trailing"),
      match: collapse(match[0]),
      after: context(text, end, Math.min(text.length, end + 80), "leading"),
    });
  }
  return results;
}

/** A stretch of text with whitespace collapsed, cut at a word boundary on the far side. */
function context(text: string, start: number, end: number, keep: "leading" | "trailing"): string {
  if (end <= start) return "";
  let piece = collapse(text.slice(start, end));
  // Drop a partial word at the cut end, unless the cut is the start/end of the section.
  if (keep === "trailing" && start > 0) {
    const space = piece.indexOf(" ");
    if (space >= 0) piece = piece.slice(space);
    return "…" + piece;
  }
  if (keep === "leading" && end < text.length) {
    const space = piece.lastIndexOf(" ");
    if (space >= 0) piece = piece.slice(0, space);
    return piece + "…";
  }
  return piece;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ");
}
