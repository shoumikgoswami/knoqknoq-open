import type { CapabilityMap } from "./policy";

/**
 * Text kept from the owner's own website, so the assistant has more to answer from than short facts.
 * Nothing here reaches a visitor until the owner has turned that page on.
 */
export interface ProfilePage {
  id: string;
  url: string;
  title: string;
  text: string;
  /** pending: read from the site and not yet approved. */
  state: "pending" | "published" | "withdrawn";
}

export interface Passage { pageId: string; url: string; title: string; text: string }

export const PAGE_LIMITS = { maxPages: 8, maxChars: 5_000, passageChars: 600, passages: 4 };
/** Uploaded documents are longer than a web page. Each is stored as its own value. */
export const DOC_LIMITS = { maxDocs: 10, maxChars: 40_000 };

/** Contact details are never the assistant's to share, so they are removed before the text is stored. */
export function cleanPageText(text: string, maxChars = PAGE_LIMITS.maxChars): string {
  return text
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060\ufeff]/g, " ")
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu, "[contact removed]")
    // Nine or more digits, not preceded by a currency sign, reads as a phone number rather than a price or a year range.
    .replace(/(?<![$€£₹\d.,])\+?\(?\d[\d\s().-]{7,}\d/g, (m) => (m.replace(/\D/g, "").length >= 9 ? "[contact removed]" : m))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

/** A page mixes services, prices and past work, so it is shared only when both topics are open. */
export const sharablePages = (pages: ProfilePage[], caps: CapabilityMap) =>
  caps.expertise === "allow" && caps.examples === "allow" ? pages.filter((p) => p.state === "published") : [];

function split(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    for (let rest = sentence; rest; rest = rest.slice(PAGE_LIMITS.passageChars)) {
      const bit = rest.slice(0, PAGE_LIMITS.passageChars);
      if (cur && cur.length + bit.length >= PAGE_LIMITS.passageChars) { out.push(cur); cur = ""; }
      cur = cur ? `${cur} ${bit}` : bit;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const STOP = new Set("the and you your are for can what how who have has with does did was about that this any tell would could much our from they them their there when where which will into more some".split(" "));
const stems = (s: string) =>
  new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => (w.length > 3 ? w.replace(/(ing|s)$/, "") : w)));

/** What people ask and what websites write are often different words for the same thing. */
const ALIKE = [["price", "cost", "charge", "fee", "rate", "budget"], ["work", "project", "portfolio", "client", "case"], ["service", "offer", "help"], ["long", "timeline", "week", "duration", "turnaround"], ["where", "location", "based", "remote"]].map((g) => new Set(g.flatMap((w) => [...stems(w)])));
const widen = (asked: Set<string>) => {
  const out = new Set(asked);
  for (const w of asked) for (const g of ALIKE) if (g.has(w)) g.forEach((x) => out.add(x));
  return out;
};

/** The few passages that best match the question. Rare words count for more than common ones. */
export function relevantPassages(pages: ProfilePage[], query: string, limit = PAGE_LIMITS.passages): Passage[] {
  const seen = new Set<string>();
  const all: (Passage & { words: Set<string> })[] = [];
  for (const p of pages) {
    for (const text of split(p.text)) {
      if (seen.has(text)) continue; // the same block repeated across pages
      seen.add(text);
      all.push({ pageId: p.id, url: p.url, title: p.title, text, words: stems(`${p.title} ${text}`) });
    }
  }
  const asked = widen(stems(query));
  const weight = new Map([...asked].map((w) => [w, Math.log(1 + all.length / (1 + all.filter((x) => x.words.has(w)).length))]));
  return all
    .map((x, i) => ({ x, i, score: [...asked].reduce((n, w) => n + (x.words.has(w) ? weight.get(w)! : 0), 0) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map(({ x: { words: _words, ...passage } }) => passage);
}

/** Website text is quoted, and cannot close its own fence. */
export const fencePassage = (p: Passage) =>
  `<site_excerpt url="${p.url.replace(/["<>]/g, "")}">${p.text.replace(/<\/?\s*(site_excerpt|visitor_message)[^>]*>/gi, "")}</site_excerpt>`;
