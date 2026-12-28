import { describe, expect, it } from "vitest";
import { accentPair, contrast, parseHex } from "../src/shared/contrast";

describe("accent contrast fallback", () => {
  it("computes WCAG ratios", () => {
    expect(contrast(parseHex("#000")!, parseHex("#fff")!)).toBeCloseTo(21, 0);
    expect(parseHex("nope")).toBeNull();
  });
  it("uses white text on dark accents and dark ink on light accents", () => {
    expect(accentPair("#1a3a8f")).toMatchObject({ fg: "#FFFFFF", custom: true });
    expect(accentPair("#ffe066")).toMatchObject({ fg: "#151518", custom: true });
  });
  it("always yields at least 4.5:1", () => {
    for (const c of ["#777777", "#808080", "#0a84ff", "#ff6600", "#00aa88", "#888", "#123456", "#fedcba"]) {
      const p = accentPair(c);
      expect(contrast(parseHex(p.bg)!, parseHex(p.fg)!)).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("falls back to the Aura action colour when the accent is invalid or fails", () => {
    expect(accentPair("javascript:1")).toEqual({ bg: "#151518", fg: "#FFFFFF", custom: false });
    expect(accentPair(undefined).custom).toBe(false);
    expect(accentPair("#777777", 7.5)).toMatchObject({ custom: false });
  });
});
