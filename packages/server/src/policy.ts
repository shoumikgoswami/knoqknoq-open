/**
 * The owner's published sharing policy and fact list, as a public conversation sees them. Every path
 * that reaches a model for a visitor goes through visitorKnowledge, so a restriction holds everywhere.
 */
import { DEFAULT_CAPABILITIES, sharableFacts, sharablePages, type CapabilityMap, type ProfileFact, type ProfilePage } from "@knoqknoq/core";
import { documents } from "./assistant";
import type { OwnerData } from "./ports";

export interface PolicyDoc { revision: number; capabilities: CapabilityMap; publishedAt: number | null }
const KEPT = 20;

export const currentPolicy = async (owner: OwnerData): Promise<PolicyDoc> =>
  (await owner.section<PolicyDoc>("policy")) ?? { revision: 0, capabilities: DEFAULT_CAPABILITIES, publishedAt: null };

/** When sharing last changed. Assistant replies older than this are not fed back to the model. */
export const knowledgeChangedAt = async (owner: OwnerData): Promise<number> =>
  (await owner.section<{ changedAt: number }>("knowledge"))?.changedAt ?? 0;
export const markKnowledgeChanged = (owner: OwnerData, at: number) => owner.setSection("knowledge", { changedAt: at });

/** Stores a new immutable revision. Returns undefined when the caller was editing an older one. */
export async function publishPolicy(owner: OwnerData, expected: number, capabilities: CapabilityMap, now: number): Promise<PolicyDoc | undefined> {
  const cur = await currentPolicy(owner);
  if (cur.revision !== expected) return undefined;
  const next: PolicyDoc = { revision: cur.revision + 1, capabilities, publishedAt: now };
  const history = (await owner.section<PolicyDoc[]>("policyHistory")) ?? [];
  await owner.setSection("policyHistory", [...history, next].slice(-KEPT));
  await owner.setSection("policy", next);
  await markKnowledgeChanged(owner, now);
  return next;
}

export const storedPages = async (owner: OwnerData): Promise<ProfilePage[]> => (await owner.section<ProfilePage[]>("pages")) ?? [];

export async function visitorKnowledge(owner: OwnerData): Promise<{ facts: ProfileFact[]; all: ProfileFact[]; pages: ProfilePage[]; policy: PolicyDoc; changedAt: number }> {
  const [all, stored, uploaded, policy, changedAt] = await Promise.all([owner.facts(), storedPages(owner), documents(owner), currentPolicy(owner), knowledgeChangedAt(owner)]);
  // Uploaded documents are searched like website pages, under the same sharing rule.
  return { facts: sharableFacts(all, policy.capabilities), all, pages: sharablePages([...stored, ...uploaded], policy.capabilities), policy, changedAt };
}
