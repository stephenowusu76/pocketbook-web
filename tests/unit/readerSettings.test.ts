// Port of ReaderSettingsTests.swift.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canDecreaseFontSize,
  decreaseFontSize,
  DEFAULT_SETTINGS,
  FONT_SCALES,
  increaseFontSize,
  loadSettings,
  pageStyle,
  PALETTES,
  parseSettings,
  saveSettings,
} from "../../src/reader/settings";

describe("reader settings", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("loads partial and unknown values", () => {
    const settings = parseSettings({ theme: "dark", font: "comicSans", fontScale: 9 });
    expect(settings.theme).toBe("dark");
    expect(settings.font).toBe("original"); // unknown → default
    expect(settings.layout).toBe("paged"); // missing → default
    expect(settings.fontScale).toBe(2.5); // clamped to the largest size
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ fontScale: NaN }).fontScale).toBe(1);
    // Settings saved before PDF support still load, with the PDF defaults.
    const old = parseSettings({ theme: "sepia", layout: "scroll" });
    expect(old.pdfLayout).toBe("paged");
    expect(old.invertPDFPages).toBe(false);
    expect(parseSettings({ pdfLayout: "scroll", invertPDFPages: true })).toMatchObject({ pdfLayout: "scroll", invertPDFPages: true });
  });

  it("steps the text size through the scale", () => {
    let settings = increaseFontSize(DEFAULT_SETTINGS);
    expect(settings.fontScale).toBe(1.15);
    settings = decreaseFontSize(decreaseFontSize(settings));
    expect(settings.fontScale).toBe(0.85);

    settings = { ...settings, fontScale: FONT_SCALES[0] };
    expect(canDecreaseFontSize(settings)).toBe(false);
    expect(decreaseFontSize(settings).fontScale).toBe(FONT_SCALES[0]);
  });

  it("follows the system with the Auto theme", () => {
    expect(pageStyle(DEFAULT_SETTINGS, false).background).toBe(PALETTES.light.background);
    expect(pageStyle(DEFAULT_SETTINGS, true).background).toBe(PALETTES.dark.background);
    expect(pageStyle({ ...DEFAULT_SETTINGS, theme: "sepia" }, true).background).toBe(PALETTES.sepia.background);
  });

  it("carries the chosen font and layout to the page", () => {
    expect(pageStyle(DEFAULT_SETTINGS, false).fontFamily).toBeNull();
    const style = pageStyle({ ...DEFAULT_SETTINGS, font: "georgia", layout: "scroll" }, false);
    expect(style.fontFamily).toBe("Georgia, serif");
    expect(style.paginated).toBe(false);
  });

  it("persists, and survives storage that throws", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    saveSettings({ ...DEFAULT_SETTINGS, theme: "sepia" });
    expect(loadSettings().theme).toBe("sepia");

    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    expect(() => saveSettings(DEFAULT_SETTINGS)).not.toThrow();
  });
});
