import type { ProfileFact } from "./persona";

/**
 * What the public assistant may share or accept (spec 23.4). Enforced by what the model is given and
 * which routes run, not by asking the model to behave. Availability and private data are always
 * blocked in P0, so they are not part of the editable map.
 */
export type CapabilityLevel = "allow" | "ask" | "block";
export interface CapabilityMap {
  /** Biography, services and published pricing. */
  expertise: CapabilityLevel;
  /** Projects and case studies. */
  examples: CapabilityLevel;
  /** Quote, proposal and meeting requests. "ask" means one owner decision each. */
  requests: "ask" | "block";
}
export const DEFAULT_CAPABILITIES: CapabilityMap = { expertise: "allow", examples: "allow", requests: "ask" };
export type FactCategory = "expertise" | "examples";

export const factCategory = (f: ProfileFact): FactCategory =>
  f.category ?? (/project|case study|portfolio|client/i.test(f.fact) ? "examples" : "expertise");

export const publishedFacts = (facts: ProfileFact[]) => facts.filter((f) => f.state !== "withdrawn");

/** The only facts a public conversation is ever given. */
export const sharableFacts = (facts: ProfileFact[], caps: CapabilityMap) =>
  publishedFacts(facts).filter((f) => caps[factCategory(f)] === "allow");

const TOPIC: Record<FactCategory, string> = { expertise: "experience, services and pricing", examples: "past projects and examples" };

/** Wording only. The facts for a restricted topic are already left out before this is read. */
export function capabilityLines(caps: CapabilityMap, ownerName: string): string[] {
  return (["expertise", "examples"] as const).flatMap((k) => {
    if (caps[k] === "allow") return [];
    if (caps[k] === "ask" && caps.requests === "ask") return [`Questions about ${TOPIC[k]} are answered by ${ownerName} personally. Say so and offer the request form. Do not guess.`];
    return [`Do not discuss ${TOPIC[k]}. Say briefly that you cannot help with that here, then offer help with something else.`];
  });
}
