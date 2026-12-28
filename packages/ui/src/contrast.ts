/** WCAG contrast helpers shared by the loader button and the chat UI. */

export type RGB = [number, number, number];

export const INK_DARK = "#151518";
export const INK_LIGHT = "#FFFFFF";

export function parseHex(input: string | undefined | null): RGB | null {
  if (!input) return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function luminance([r, g, b]: RGB): number {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export interface AccentPair { bg: string; fg: string; custom: boolean }

/**
 * Apply a site accent to a filled surface (visitor bubble, launcher). Text colour is
 * chosen between white and dark ink for >= 4.5:1. If no valid accent, or nothing reaches
 * 4.5:1, fall back to the Aura action colour (dark ink on white text).
 */
export function accentPair(accent: string | undefined | null, minRatio = 4.5): AccentPair {
  const fallback: AccentPair = { bg: INK_DARK, fg: INK_LIGHT, custom: false };
  const rgb = parseHex(accent);
  if (!rgb) return fallback;
  const white = contrast(rgb, parseHex(INK_LIGHT)!);
  const dark = contrast(rgb, parseHex(INK_DARK)!);
  const best = dark >= white ? { fg: INK_DARK, r: dark } : { fg: INK_LIGHT, r: white };
  if (best.r < minRatio) return fallback;
  return { bg: normaliseHex(accent!), fg: best.fg, custom: true };
}

export function normaliseHex(h: string): string {
  const rgb = parseHex(h);
  if (!rgb) return INK_DARK;
  return "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
}
