// A reading position. Port of the native app's EPUBCore/Model/Location.swift.
//
// `progression` survives font-size and window changes approximately; `anchor` (a node path plus
// character offset within the chapter) pins the exact sentence, so the reader can put it back on
// screen after the text is re-laid out at a different size.

export interface Location {
  /** Index into `Book.spine`. */
  readonly spineIndex: number;
  /** Fraction of the spine item already read, 0…1. */
  readonly progression: number;
  /** Optional element id to scroll to (from a TOC entry or link). */
  readonly fragment?: string;
  /** Position of the first visible character, written and read by the reader's script
   *  (`"4/1/0:23"`: child-node indices from `<body>`, then a character offset). */
  readonly anchor?: string;
}

/** A location with its values clamped: spine index ≥ 0, progression in 0…1 (0 if not a number). */
export function makeLocation(spineIndex: number, progression = 0, fragment?: string | null, anchor?: string | null): Location {
  const location: { -readonly [K in keyof Location]: Location[K] } = {
    spineIndex: Number.isFinite(spineIndex) ? Math.max(0, Math.trunc(spineIndex)) : 0,
    progression: Number.isFinite(progression) ? Math.min(1, Math.max(0, progression)) : 0,
  };
  if (fragment) location.fragment = fragment;
  if (anchor) location.anchor = anchor;
  return location;
}

/** Reads a saved location, tolerating missing or wrongly typed fields (positions saved by older
 *  versions). Null if there's no usable spine index. */
export function parseLocation(value: unknown): Location | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.spineIndex !== "number") return null;
  return makeLocation(
    v.spineIndex,
    typeof v.progression === "number" ? v.progression : 0,
    typeof v.fragment === "string" ? v.fragment : undefined,
    typeof v.anchor === "string" ? v.anchor : undefined,
  );
}
