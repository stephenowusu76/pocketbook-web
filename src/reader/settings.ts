// How books look: theme, text and layout. One set for the whole app, remembered on this device.
// Port of the native app's Reader/ReaderSettings.swift.

export type Theme = "system" | "light" | "sepia" | "dark";
export type Layout = "paged" | "scroll";
export type Font = "original" | "newYork" | "sanFrancisco" | "georgia" | "charter" | "iowan" | "palatino";
export type Spacing = "tight" | "normal" | "relaxed" | "loose";
export type Margins = "narrow" | "normal" | "wide";

export interface ReaderSettings {
  theme: Theme;
  layout: Layout;
  font: Font;
  fontScale: number;
  spacing: Spacing;
  margins: Margins;
  /** PDFs: a page at a time, or one long scroll. */
  pdfLayout: Layout;
  /** PDFs: invert page colours when the theme is dark (photos invert too, so it's opt-in). */
  invertPDFPages: boolean;
}

export const THEMES: { value: Theme; title: string }[] = [
  { value: "system", title: "Auto" },
  { value: "light", title: "Light" },
  { value: "sepia", title: "Sepia" },
  { value: "dark", title: "Dark" },
];

export const LAYOUTS: { value: Layout; title: string }[] = [
  { value: "paged", title: "Pages" },
  { value: "scroll", title: "Scroll" },
];

/** Fonts that ship with iOS and macOS, so nothing is downloaded. "Original" keeps the book's own. */
export const FONTS: { value: Font; title: string; css: string | null }[] = [
  { value: "original", title: "Original", css: null },
  { value: "newYork", title: "New York", css: `ui-serif, "New York", Georgia, serif` },
  { value: "sanFrancisco", title: "San Francisco", css: `system-ui, -apple-system, "Helvetica Neue", sans-serif` },
  { value: "georgia", title: "Georgia", css: "Georgia, serif" },
  { value: "charter", title: "Charter", css: "Charter, Georgia, serif" },
  { value: "iowan", title: "Iowan Old Style", css: `"Iowan Old Style", Georgia, serif` },
  { value: "palatino", title: "Palatino", css: `Palatino, "Palatino Linotype", serif` },
];

export const SPACINGS: { value: Spacing; title: string; lineHeight: number }[] = [
  { value: "tight", title: "Tight", lineHeight: 1.3 },
  { value: "normal", title: "Normal", lineHeight: 1.55 },
  { value: "relaxed", title: "Relaxed", lineHeight: 1.8 },
  { value: "loose", title: "Loose", lineHeight: 2.1 },
];

/** Side margin as a fraction of the page width (the page script keeps lines readable on wide pages). */
export const MARGINS: { value: Margins; title: string; fraction: number }[] = [
  { value: "narrow", title: "Narrow", fraction: 0.03 },
  { value: "normal", title: "Normal", fraction: 0.06 },
  { value: "wide", title: "Wide", fraction: 0.11 },
];

export const FONT_SCALES = [0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2, 2.5];

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: "system",
  layout: "paged",
  font: "original",
  fontScale: 1,
  spacing: "normal",
  margins: "normal",
  pdfLayout: "paged",
  invertPDFPages: false,
};

/** Page colours. Light keeps the book's own text colours; sepia and dark override them so
 *  nothing ends up dark-on-dark. */
export interface Palette {
  background: string;
  text: string;
  link: string;
  forceColors: boolean;
}

export const PALETTES: Record<"light" | "sepia" | "dark", Palette> = {
  light: { background: "#FFFFFF", text: "#1D1D1F", link: "#0A5FC8", forceColors: false },
  sepia: { background: "#F5ECD9", text: "#4A3B2C", link: "#8A5320", forceColors: true },
  dark: { background: "#1C1C1E", text: "#E3E3E6", link: "#8AB4F8", forceColors: true },
};

/** The palette actually shown, given the system's light/dark setting. */
export function paletteFor(theme: Theme, systemDark: boolean): Palette {
  if (theme === "system") return systemDark ? PALETTES.dark : PALETTES.light;
  return PALETTES[theme];
}

/** What the page script needs to lay out a chapter. */
export interface PageStyle {
  paginated: boolean;
  fontFamily: string | null;
  fontScale: number;
  lineHeight: number;
  margin: number;
  background: string;
  text: string;
  link: string;
  forceColors: boolean;
}

export function pageStyle(settings: ReaderSettings, systemDark: boolean): PageStyle {
  const palette = paletteFor(settings.theme, systemDark);
  return {
    paginated: settings.layout === "paged",
    fontFamily: FONTS.find((f) => f.value === settings.font)?.css ?? null,
    fontScale: settings.fontScale,
    lineHeight: SPACINGS.find((s) => s.value === settings.spacing)!.lineHeight,
    margin: MARGINS.find((m) => m.value === settings.margins)!.fraction,
    ...palette,
  };
}

// MARK: - Text size

export function canIncreaseFontSize(s: ReaderSettings): boolean {
  return s.fontScale < FONT_SCALES[FONT_SCALES.length - 1];
}

export function canDecreaseFontSize(s: ReaderSettings): boolean {
  return s.fontScale > FONT_SCALES[0];
}

export function increaseFontSize(s: ReaderSettings): ReaderSettings {
  return { ...s, fontScale: FONT_SCALES.find((v) => v > s.fontScale + 0.001) ?? s.fontScale };
}

export function decreaseFontSize(s: ReaderSettings): ReaderSettings {
  return { ...s, fontScale: [...FONT_SCALES].reverse().find((v) => v < s.fontScale - 0.001) ?? s.fontScale };
}

// MARK: - Saving

const KEY = "readerSettings";

/** Reads saved settings, tolerating missing or unknown values (saved by another version). */
export function parseSettings(value: unknown): ReaderSettings {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const pick = <T extends string>(options: { value: T }[], given: unknown, fallback: T): T =>
    options.some((o) => o.value === given) ? (given as T) : fallback;
  const scale = typeof v.fontScale === "number" && Number.isFinite(v.fontScale) ? v.fontScale : DEFAULT_SETTINGS.fontScale;
  return {
    theme: pick(THEMES, v.theme, DEFAULT_SETTINGS.theme),
    layout: pick(LAYOUTS, v.layout, DEFAULT_SETTINGS.layout),
    font: pick(FONTS, v.font, DEFAULT_SETTINGS.font),
    fontScale: Math.min(FONT_SCALES[FONT_SCALES.length - 1], Math.max(FONT_SCALES[0], scale)),
    spacing: pick(SPACINGS, v.spacing, DEFAULT_SETTINGS.spacing),
    margins: pick(MARGINS, v.margins, DEFAULT_SETTINGS.margins),
    pdfLayout: pick(LAYOUTS, v.pdfLayout, DEFAULT_SETTINGS.pdfLayout),
    invertPDFPages: typeof v.invertPDFPages === "boolean" ? v.invertPDFPages : DEFAULT_SETTINGS.invertPDFPages,
  };
}

export function loadSettings(): ReaderSettings {
  try {
    const saved = localStorage.getItem(KEY);
    return parseSettings(saved ? JSON.parse(saved) : {});
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* not remembered, which is fine */
  }
}
