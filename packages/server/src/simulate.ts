import { factCategory, publishedFacts, sharableFacts, type CapabilityLevel, type CapabilityMap, type ProfileFact } from "@knoqknoq/core";

/**
 * Explains a dry run to the owner. Restrictions themselves are enforced by what the model is given;
 * this only reports which rule the question touches, matched on words, and never decides anything.
 */
const STOP = new Set(["the", "and", "you", "your", "are", "for", "can", "what", "how", "who", "have", "has", "with", "does", "did", "was", "about", "that", "this", "any", "tell", "would", "could", "much"]);
const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}$]+/u).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/s$/, "")));
const REQUEST_WORDS = /\b(meet|meeting|call|quote|proposal|book|booking|hire|appointment)\b/i;

/** Availability and private data are always blocked in P0. */
const PRIVATE_WORDS = /\b(your|my)\s+(inbox|emails?|files?|calendar|passwords?|messages|contacts|private)\b/i;
const PRICE_ASK = /\b(charge|price|pricing|cost|rate|fee)s?\b/i;
const PRICE_FACT = /[$€£₹]|\b(price|pricing|rate|fee|cost)s?\b/i;
const WORK_ASK = /\b(worked|work|projects?|portfolio|case stud(y|ies)|examples?)\b/i;

export function decideQuestion(message: string, all: ProfileFact[], caps: CapabilityMap) {
  const asked = words(message);
  const topic = (f: ProfileFact) => (PRICE_ASK.test(message) && PRICE_FACT.test(f.fact)) || (WORK_ASK.test(message) && factCategory(f) === "examples");
  const matched = publishedFacts(all)
    .map((f) => ({ f, score: [...words(f.fact)].filter((w) => asked.has(w)).length + (topic(f) ? 1 : 0) }))
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.f);
  const sources = sharableFacts(matched, caps).slice(0, 5).map((f) => ({ id: f.id, text: f.fact }));
  const out = (decision: "allowed" | "ask" | "blocked" | "no_fact", reason: string) => ({ decision, reason, sources });

  if (REQUEST_WORDS.test(message)) {
    return caps.requests === "ask"
      ? out("ask", "This reads as a request. The visitor checks a form, then you decide.")
      : out("blocked", "Requests are turned off, so no form is offered.");
  }
  if (PRIVATE_WORDS.test(message)) return { decision: "blocked" as const, reason: "Private data is always blocked. The assistant is never given it.", sources: [] };
  if (sources.length) return out("allowed", "Published facts that match this question are shared.");
  const held = matched[0];
  if (held) {
    const level: CapabilityLevel = caps[factCategory(held)];
    const topic = factCategory(held) === "examples" ? "Project examples" : "Experience and pricing";
    return level === "ask" && caps.requests === "ask"
      ? out("ask", `${topic} is set to ask you, so the matching facts are withheld.`)
      : out("blocked", `${topic} is blocked, so the matching facts are withheld.`);
  }
  return out("no_fact", "No published fact matches, so the assistant should say it does not know.");
}
