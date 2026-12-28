/** Build the chat's palette from the host page's theme. */
import { FONT_STACKS, mix, ratio, type SiteTheme } from "../shared/theme";

/** The colour moved toward `toward` only as far as needed to reach `min` against every background. */
function readable(color: string, toward: string, backgrounds: string[], min = 4.5): string {
  for (let t = 0; t < 1; t += 0.1) {
    const c = mix(color, toward, t);
    if (backgrounds.every((bg) => ratio(c, bg) >= min)) return c;
  }
  return toward;
}

export function siteVars(t: SiteTheme): Record<string, string> {
  const { bg, ink, accent, onAccent } = t;
  const inset = mix(bg, ink, 0.05);
  const hover = mix(bg, ink, 0.1);
  const surfaces = [bg, inset];
  const link = surfaces.every((s) => ratio(accent, s) >= 4.5) ? accent : ink;
  const status = (name: string, base: string) => {
    const tint = mix(bg, base, 0.12);
    return { [`--${name}`]: readable(base, ink, [bg, tint]), [`--${name}bg`]: tint };
  };
  return {
    "--canvas": bg, "--surface": bg, "--inset": inset, "--hover": hover,
    "--ink": ink, "--ink2": readable(mix(ink, bg, 0.15), ink, surfaces), "--muted": readable(mix(ink, bg, 0.28), ink, surfaces),
    "--line": mix(bg, ink, 0.18), "--field": readable(mix(bg, ink, 0.45), ink, [bg], 3),
    "--accent": accent, "--on-accent": onAccent, "--action": accent, "--on-action": onAccent, "--link": link,
    ...status("ok", "#15ab76"), ...status("pend", "#d98a1f"), ...status("err", "#e0454b"),
    "--radius": t.radius + "px", "--control": Math.min(t.radius, 22) + "px",
    "--font": FONT_STACKS[t.font],
  };
}

export function applySiteTheme(root: HTMLElement, t: SiteTheme): void {
  for (const [k, v] of Object.entries(siteVars(t))) root.style.setProperty(k, v);
  root.style.colorScheme = ratio("#ffffff", t.bg) > ratio("#000000", t.bg) ? "dark" : "light";
}
