import { describe, expect, it } from "vitest";
import { formatBytes } from "../../src/app/hooks";
import { parseRoute, routeHref } from "../../src/app/router";

describe("routes", () => {
  it.each([
    ["", "library"],
    ["#", "library"],
    ["#/", "library"],
    ["#/settings", "settings"],
    ["#settings", "settings"],
    ["#/settings?x=1", "settings"],
    ["#/nowhere", "library"],
    ["#/read", "library"],
    ["#/read/", "library"],
    ["#/read/abc-123", "read"],
    ["#/read/%E0%A4%A", "library"],
  ])("%j is %s", (hash, name) => {
    expect(parseRoute(hash).name).toBe(name);
  });

  it("round-trips", () => {
    for (const name of ["library", "settings"] as const) expect(parseRoute(routeHref({ name }))).toEqual({ name });
    const read = { name: "read", id: "a b/ç" } as const;
    expect(parseRoute(routeHref(read))).toEqual(read);
  });
});

describe("formatBytes", () => {
  it.each([
    [0, "0 bytes"],
    [1023, "1023 bytes"],
    [1024, "1.0 KB"],
    [5 * 1024 * 1024 + 300_000, "5.3 MB"],
    [39322 * 1024 * 1024, "38 GB"],
  ])("%d → %s", (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});
