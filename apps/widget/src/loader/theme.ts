/** Read colours, corner radius and font kind from the host page. Reads computed styles only. */
import { parseHex } from "@knoqknoq/ui/contrast";
import { ratio, resolveTheme, toHex, type SiteTheme } from "../shared/theme";

/** A computed colour as #rrggbb, or undefined when it is (mostly) transparent. */
export function cssHex(value: string, doc: Document): string | undefined {
  if (!value || value === "transparent") return undefined;
  if (parseHex(value)) return toHex(parseHex(value)!);
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?/.exec(value);
  if (m) {
    const a = m[4] === undefined ? 1 : parseFloat(m[4]) / (m[4].endsWith("%") ? 100 : 1);
    return a < 0.6 ? undefined : toHex([+m[1]!, +m[2]!, +m[3]!]);
  }
  // oklch(), color() and friends: let a canvas convert them.
  if (!value.includes("(")) return undefined;
  const c = doc.createElement("canvas");
  c.width = c.height = 1;
  const g = c.getContext?.("2d");
  if (!g) return undefined;
  g.fillStyle = value;
  g.fillRect(0, 0, 1, 1);
  const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data;
  return a! < 153 ? undefined : toHex([r!, gr!, b!]);
}

const chroma = (h: string) => { const c = parseHex(h)!; return Math.max(...c) - Math.min(...c); };

function fontKind(family: string): SiteTheme["font"] {
  const list = family.toLowerCase().split(",").map((s) => s.trim().replace(/["']/g, ""));
  const last = list[list.length - 1]!;
  if (last === "monospace" || /mono|courier|consol/.test(list[0]!)) return "mono";
  if (last === "serif" || /^(georgia|times|garamond|merriweather|playfair|lora)/.test(list[0]!)) return "serif";
  return "sans";
}

/**
 * How much an element says about the site's look. Buttons on the first screen count for far more
 * than ones further down, which are often demos or one-off promotions. Hidden, tiny and card-sized
 * elements don't count, and nor do cookie banners, which often bring their own colours.
 */
function weight(e: Element, win: Window): number {
  if ((e as Element & { checkVisibility?: () => boolean }).checkVisibility?.() === false) return 0;
  const banner = e.closest('[class*="cookie" i],[id*="cookie" i],[class*="consent" i],[id*="consent" i]');
  if (banner && banner !== e.ownerDocument.body && banner !== e.ownerDocument.documentElement) return 0;
  const r = e.getBoundingClientRect();
  if (!r.width && !r.height) return 1; // no layout to go by
  if (r.width < 32 || r.height < 18 || r.width * r.height > 60000) return 0;
  return r.top + win.scrollY < win.innerHeight ? 5 : 1;
}

export function readTheme(win: Window & typeof globalThis, forced?: string): SiteTheme {
  const doc = win.document;
  const css = (e: Element) => win.getComputedStyle(e);
  const body = doc.body ?? doc.documentElement;
  const bg = cssHex(css(body).backgroundColor, doc) ?? cssHex(css(doc.documentElement).backgroundColor, doc) ?? "#ffffff";
  const ink = cssHex(css(body).color, doc);

  // The accent: the colour the site declares for the browser bar if it is a real colour, else the fill
  // its buttons use most. First-screen fills come first, then colourful ones over black, white and grey.
  const found = new Map<string, { n: number; top: boolean; el: Element }>();
  for (const e of Array.from(doc.querySelectorAll('button,[role="button"],input[type="submit"],a')).slice(0, 300)) {
    const s = css(e);
    const w = s.display === "none" || s.visibility === "hidden" ? 0 : weight(e, win);
    if (!w) continue;
    const c = cssHex(s.backgroundColor, doc);
    if (!c || ratio(c, bg) < 1.5) continue;
    const hit = found.get(c);
    if (hit) { hit.n += w; hit.top ||= w > 1; }
    else found.set(c, { n: w, top: w > 1, el: e });
  }
  const best = [...found].sort((a, b) =>
    Number(b[1].top) - Number(a[1].top) || Number(chroma(b[0]) >= 40) - Number(chroma(a[0]) >= 40) || b[1].n - a[1].n)[0];

  const declared = cssHex(doc.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? "", doc);
  let accent = declared && chroma(declared) >= 40 && ratio(declared, bg) >= 1.5 ? declared : best?.[0];
  if (!accent) {
    const link = doc.querySelector("main a[href], a[href]");
    const c = link ? cssHex(css(link).color, doc) : undefined;
    if (c && chroma(c) >= 40) accent = c;
  }
  const shape = best?.[1].el ?? doc.querySelector('button,input[type="submit"]');
  let radius: number | undefined;
  if (shape) {
    const v = css(shape).borderTopLeftRadius;
    radius = v.endsWith("%") ? 24 : parseFloat(v) || 0;
  }
  return resolveTheme(
    { bg, ink, accent, onAccent: best && accent === best[0] ? cssHex(css(best[1].el).color, doc) : undefined, radius, font: fontKind(css(body).fontFamily) },
    forced,
  );
}
