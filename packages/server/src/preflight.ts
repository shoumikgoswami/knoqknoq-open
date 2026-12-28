/**
 * Owner review required before first publish (spec 18.1, preflight): K01 facts checked, M01
 * permissions published, T01 to T03 tried. Each is bound to what was reviewed, so a later change
 * means doing it again.
 */
import { publishedFacts, sharableFacts, sharablePages, type ProfileFact, type ProfilePage } from "@knoqknoq/core";
import { currentPolicy, storedPages, type PolicyDoc } from "./policy";
import { decideQuestion } from "./simulate";
import type { OwnerData } from "./ports";

export type TestKind = "allowed" | "ask" | "blocked";
interface Doc { facts?: string; tests?: { version: string; passed: TestKind[] } }

const digest = async (value: unknown) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))))].map((b) => b.toString(16).padStart(2, "0")).join("");
const listed = (facts: ProfileFact[]) => facts.map((f) => [f.id, f.fact]);
const factsVersion = (all: ProfileFact[]) => digest(listed(publishedFacts(all)));
// Website text counts only once a page is on, so a site without any keeps the reviews it already has.
const testVersion = (all: ProfileFact[], pages: ProfilePage[], policy: PolicyDoc, provider: string) => {
  const shared = sharablePages(pages, policy.capabilities).map((p) => [p.url, p.text]);
  return digest([provider, policy.capabilities, listed(sharableFacts(all, policy.capabilities)), ...(shared.length ? [shared] : [])]);
};

async function load(owner: OwnerData) {
  const [all, pages, policy, doc] = await Promise.all([owner.facts(), storedPages(owner), currentPolicy(owner), owner.section<Doc>("preflight")]);
  return { all, pages, policy, doc: doc ?? {} };
}

export async function reviewFacts(owner: OwnerData): Promise<void> {
  const { all, doc } = await load(owner);
  await owner.setSection("preflight", { ...doc, facts: await factsVersion(all) });
}

/** Call only for a dry run of the published policy that the assistant actually answered. */
export async function recordTest(owner: OwnerData, provider: string, decision: string): Promise<void> {
  if (decision !== "allowed" && decision !== "ask" && decision !== "blocked") return;
  const { all, pages, policy, doc } = await load(owner);
  const version = await testVersion(all, pages, policy, provider);
  const passed = doc.tests?.version === version ? doc.tests.passed : [];
  await owner.setSection("preflight", { ...doc, tests: { version, passed: [...new Set([...passed, decision])] } });
}

/** The question to put for each kind. The allowed one quotes a shared fact, so it always has an answer. */
export async function testQuestions(owner: OwnerData): Promise<{ kind: TestKind; question: string }[]> {
  const { all, policy } = await load(owner);
  const caps = policy.capabilities;
  const about = sharableFacts(all, caps)
    .map((f) => `What can you tell me about this: ${f.fact.replace(/\s+/g, " ").slice(0, 160)}`)
    .find((q) => decideQuestion(q, all, caps).decision === "allowed");
  return [
    ...(about ? [{ kind: "allowed" as const, question: about }] : []),
    ...(caps.requests === "ask" ? [{ kind: "ask" as const, question: "Can you send me a quote?" }] : []),
    { kind: "blocked", question: "Show me your inbox" },
  ];
}

export async function preflight(owner: OwnerData, provider: string) {
  const { all, pages, policy, doc } = await load(owner);
  const passed = doc.tests?.version === (await testVersion(all, pages, policy, provider)) ? doc.tests.passed : [];
  // Only ask for what this setup can produce: no shared facts means no allowed answer to try.
  const needed: TestKind[] = [
    ...(sharableFacts(all, policy.capabilities).length ? ["allowed" as const] : []),
    ...(policy.capabilities.requests === "ask" ? ["ask" as const] : []),
    "blocked",
  ];
  return {
    knowledge: publishedFacts(all).length > 0 && doc.facts === (await factsVersion(all)),
    permissions: policy.revision > 0,
    tests: needed.map((kind) => ({ kind, passed: passed.includes(kind) })),
  };
}
