/** The look of the site the widget sits on. Shared by the loader (which reads it) and the chat (which applies it). */
import { contrast, parseHex, type RGB } from "@knoqknoq/ui/contrast";

export interface SiteTheme {
  bg: string;
  ink: string;
  accent: string;
  onAccent: string;
  /** Button corner radius in px, 0 to 24. */
  radius: number;
  font: "sans" | "serif" | "mono";
}

export const FONT_STACKS: Record<SiteTheme["font"], string> = {
  sans: 'Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
  serif: 'Georgia,"Times New Roman",serif',
  mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
};

const rgb = (h: string) => parseHex(h)!;
export const ratio = (a: string, b: string) => contrast(rgb(a), rgb(b));
export const toHex = (c: RGB) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
/** `t` of the way from a to b. */
export function mix(a: string, b: string, t: number): string {
  const x = rgb(a), y = rgb(b);
  return toHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}
/** Black or white, whichever reads better. One of them always reaches 4.5:1. */
export const readableOn = (bg: string) => (ratio("#ffffff", bg) >= ratio("#000000", bg) ? "#ffffff" : "#000000");

const hex = (v: unknown) => (typeof v === "string" && parseHex(v) ? toHex(rgb(v)) : undefined);

/**
 * Turn what was read (or what arrived from outside) into a theme that is safe to apply:
 * only known fields, and every text/background pair readable. `forced` is the owner's own accent.
 */
export function resolveTheme(raw: unknown, forced?: string): SiteTheme {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const bg = hex(r.bg) ?? "#ffffff";
  let ink = hex(r.ink) ?? readableOn(bg);
  if (ratio(ink, bg) < 4.5) ink = readableOn(bg);
  // The button has to stand out from the page it sits on.
  const accent = [hex(forced), hex(r.accent), "#116149"].find((c) => c && ratio(c, bg) >= 1.5) ?? ink;
  let onAccent = hex(r.onAccent);
  if (!onAccent || ratio(onAccent, accent) < 4.5) onAccent = readableOn(accent);
  const radius = typeof r.radius === "number" && Number.isFinite(r.radius) ? Math.min(24, Math.max(0, Math.round(r.radius))) : 8;
  const font = r.font === "serif" || r.font === "mono" ? r.font : "sans";
  return { bg, ink, accent, onAccent, radius, font };
}
