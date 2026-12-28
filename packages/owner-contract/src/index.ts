/** Shapes of the owner API's requests and responses. */
import { z } from "zod";
import { REQUEST_STATUSES } from "@knoqknoq/core";

const iso = z.string().min(1);
export const AgentSchema = z.object({
  id: z.string(),
  slug: z.string(),
  siteUrl: z.string(),
  hostname: z.string(), // canonical host, e.g. maya.example.com
  ownerName: z.string(),
  firstName: z.string(),
  role: z.string().optional(),
  avatarUrl: z.string().nullable().optional(),
  status: z.enum(["preview", "live", "paused", "offline"]),
  proofVerified: z.boolean(),
  publishedAt: iso.nullable().optional(),
  revision: z.number().int(),
});
export type Agent = z.infer<typeof AgentSchema>;
export const PreflightSchema = z.object({
  knowledge: z.boolean(),
  permissions: z.boolean(),
  tests: z.array(z.object({ kind: z.enum(["allowed", "ask", "blocked"]), passed: z.boolean() })),
});
/** The visitor questions run together, with what the assistant answered. */
export const PreflightTestsSchema = z.object({ results: z.array(z.object({ kind: z.enum(["allowed", "ask", "blocked"]), question: z.string(), reply: z.string() })), checks: PreflightSchema });
export const FactSchema = z.object({ id: z.string(), text: z.string(), sourceUrl: z.string().nullable().optional(), ownerSupplied: z.boolean().default(false) });
export type Fact = z.infer<typeof FactSchema>;
// Requests
export const RequestItemSchema = z.object({
  id: z.string(),
  status: z.enum(REQUEST_STATUSES),
  visitor: z.object({ name: z.string(), role: z.string().optional(), company: z.string().optional(), contact: z.string().optional(), avatarUrl: z.string().nullable().optional() }),
  need: z.string(),
  budget: z.string().optional(),
  timing: z.string().optional(),
  slot: z.object({ startIso: iso, timeZone: z.string(), durationMinutes: z.number().int().optional() }).optional(),
  ruleApplied: z.string().optional(),
  source: z.enum(["chat", "mcp", "a2a", "rest"]),
  updatedAt: iso,
  revision: z.number().int(),
  takeover: z.boolean().default(false),
  deleted: z.boolean().default(false),
  kind: z.enum(["enquiry", "quote", "proposal", "meeting", "message", "lead", "reschedule", "cancel"]).optional(),
  audience: z.string().optional(),
  questions: z.array(z.string()).optional(),
  consent: z.object({ reference: z.string(), capturedAt: iso, noticeVersion: z.string() }).optional(),
  decision: z.object({ by: z.enum(["owner", "rule"]), at: iso, delivery: z.enum(["sent", "failed", "not_recorded"]) }).optional(),
});
export type RequestItem = z.infer<typeof RequestItemSchema>;
export const RequestFilterSchema = z.enum(["all", "needs_you", "handled", "declined", "rescheduled"]);
export const RequestListSchema = z.object({ items: z.array(RequestItemSchema), nextCursor: z.string().nullable().optional(), needsYouCount: z.number().int() });
export const ThreadMessageSchema = z.object({ id: z.string(), role: z.enum(["visitor", "assistant", "owner"]), text: z.string(), at: iso });
export const RequestDetailSchema = RequestItemSchema.extend({
  thread: z.array(ThreadMessageSchema),
  contactSource: z.string().optional(),
  contactCompany: z.string().optional(),
  /** Set when an action finished with something the owner should read, e.g. the calendar slot was just taken. */
  note: z.string().optional(),
});
export const DecisionInputSchema = z.object({
  decision: z.enum(["approve", "decline", "suggest"]),
  window: z.string().trim().min(2).max(200).optional(), // "next week mornings" or an ISO time
  note: z.string().trim().max(1000).optional(),
  revision: z.number().int(),
  idempotencyKey: z.string().min(8).max(100),
});
export const ReplyInputSchema = z.object({ text: z.string().trim().min(1).max(4000), revision: z.number().int(), idempotencyKey: z.string().min(8).max(100) });
export const TakeoverInputSchema = z.object({ action: z.enum(["start", "handback"]), revision: z.number().int(), idempotencyKey: z.string().min(8).max(100) });
// Rules
export const RuleSchema = z.object({
  id: z.string(),
  sentence: z.string(),
  kind: z.string(),
  readBack: z.string(),
  status: z.enum(["active", "needs_review"]),
  reason: z.string().optional(),
  active: z.boolean(),
});
export type Rule = z.infer<typeof RuleSchema>;
/** `readBack` is the sentence the owner confirmed on screen. When present the server refuses to save if its own read-back differs. */
export const RuleInputSchema = z.object({ sentence: z.string().trim().min(3, "Write the rule as a sentence.").max(300), id: z.string().optional(), readBack: z.string().max(400).optional() });
export const RuleListSchema = z.object({ items: z.array(RuleSchema), usingDefaults: z.boolean() });
// Profile and voice
export const ProfileSchema = z.object({
  name: z.string(),
  role: z.string(),
  responseTime: z.string(),
  services: z.string(),
  pricing: z.string(),
  declines: z.string(),
  photoUrl: z.string().nullable().optional(),
  facts: z.array(FactSchema),
  manualFields: z.array(z.string()).default([]),
  formality: z.number().int().min(0).max(2),
  revision: z.number().int(),
});
export type Profile = z.infer<typeof ProfileSchema>;
export const ProfileInputSchema = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(120),
  role: z.string().trim().max(160),
  responseTime: z.string().trim().max(120),
  services: z.string().trim().max(1000),
  pricing: z.string().trim().max(1000),
  declines: z.string().trim().max(1000),
  formality: z.number().int().min(0).max(2).optional(),
  revision: z.number().int(),
});
export const RescanSchema = z.object({ changed: z.array(z.object({ id: z.string(), before: z.string(), after: z.string(), sourceUrl: z.string().optional() })) });
// Settings
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a six digit hex colour like #1a73e8.");
export const SettingsSchemas = {
  connections: z.object({
    calendar: z.object({ provider: z.enum(["google_calendar", "calcom"]).nullable(), connected: z.boolean(), identity: z.string().optional(), timeZone: z.string().optional() }),
    notify: z.object({ channel: z.enum(["telegram", "email"]).nullable(), verified: z.boolean(), identity: z.string().optional() }),
    autoBook: z.boolean(),
  }),
  followups: z.object({ ownerReminder4h: z.boolean(), visitorUpdate24h: z.boolean(), slotNudge2d: z.boolean(), confirm24h: z.boolean() }),
  appearance: z.object({ accent: hex, greeting: z.string().trim().min(1).max(280) }),
  privacy: z.object({ retentionDays: z.union([z.literal(7), z.literal(14), z.literal(30)]), paused: z.boolean() }),
  access: z.object({ mcp: z.boolean(), a2a: z.boolean(), rest: z.boolean(), endpoint: z.string() }),
  embed: z.object({
    layout: z.enum(["bubble", "inline"]),
    position: z.enum(["right", "left"]),
    open: z.boolean(),
    greeting: z.string().max(280).optional(),
    allowedOrigins: z.array(z.string()),
    excludedPaths: z.array(z.string()),
    /** Take the chat's colours from the website it is on. Unset means yes. */
    matchSite: z.boolean().optional(),
    revision: z.number().int().default(0),
  }),
} as const;
export type SettingsSection = keyof typeof SettingsSchemas;
export type SettingsMap = { [K in SettingsSection]: z.infer<(typeof SettingsSchemas)[K]> };
export const SETTINGS_SECTIONS = Object.keys(SettingsSchemas) as SettingsSection[];
export const isSettingsSection = (v: string): v is SettingsSection => Object.prototype.hasOwnProperty.call(SettingsSchemas, v);
export const FlagSchema = z.object({ flag: z.string(), enabled: z.boolean() });
export const FlagListSchema = z.object({ items: z.array(FlagSchema) });
// Activity
export const ActivityItemSchema = z.object({
  id: z.string(),
  at: iso,
  channel: z.enum(["chat", "mcp", "a2a", "rest", "telegram", "email", "dashboard"]),
  outcome: z.enum(["approved", "declined", "rescheduled", "pending", "answered", "failed"]),
  summary: z.string(),
  rule: z.string().optional(),
  requestId: z.string().optional(),
});
export type ActivityItem = z.infer<typeof ActivityItemSchema>;
export const ActivityFilterSchema = z.object({ channel: ActivityItemSchema.shape.channel.optional(), outcome: ActivityItemSchema.shape.outcome.optional(), range: z.enum(["24h", "7d", "30d", "all"]).optional(), limit: z.number().int().min(1).max(100).optional() });
export const ActivityListSchema = z.object({ items: z.array(ActivityItemSchema), nextCursor: z.string().nullable().optional() });
export const FactCategorySchema = z.enum(["expertise", "examples"]);
/** Text read from the owner's website. Visitors are only answered from pages the owner has turned on. */
export const SitePageSchema = z.object({ id: z.string(), url: z.string(), title: z.string(), text: z.string(), state: z.enum(["pending", "published", "withdrawn"]) });
export const PageInputSchema = z.object({ url: z.string().url().max(2000), title: z.string().max(300), text: z.string().max(20_000) });
export const PagesInputSchema = z.object({ pages: z.array(PageInputSchema).max(8) });
export const KnowledgeInputSchema = z.object({ text: z.string().trim().min(1, "Write the fact.").max(500), category: FactCategorySchema });
export const KnowledgeActionSchema = z.object({ action: z.enum(["publish", "withdraw"]) });
export const AssistantLinkSchema = z.object({ id: z.string(), label: z.string(), url: z.string() });
export const ActionSettingsSchema = z.object({ message: z.boolean(), lead: z.boolean(), change: z.boolean(), share: z.boolean(), questions: z.boolean(), links: z.array(AssistantLinkSchema) });
export type ActionSettings = z.infer<typeof ActionSettingsSchema>;
export const ActionSettingsInputSchema = z.object({
  message: z.boolean(), lead: z.boolean(), change: z.boolean(), share: z.boolean(), questions: z.boolean(),
  links: z.array(z.object({
    id: z.string().max(64).optional(),
    label: z.string().trim().min(1, "Name the link.").max(80),
    url: z.string().trim().max(500).url("Enter a full address, starting with https://.").refine((u) => u.startsWith("https://"), "Use an https:// address."),
  })).max(10),
});
export const QuestionSchema = z.object({ id: z.string(), question: z.string(), count: z.number().int(), at: z.number() });
export type Question = z.infer<typeof QuestionSchema>;
export const AssistantSchema = z.object({ questions: z.array(QuestionSchema), documents: z.array(SitePageSchema), actions: ActionSettingsSchema });
export type Assistant = z.infer<typeof AssistantSchema>;
/** No answer means the owner dismissed the question. */
export const QuestionInputSchema = z.object({ answer: z.string().trim().min(1, "Write the answer.").max(500).optional() });
export const DocumentInputSchema = z.object({ name: z.string().trim().min(1).max(160), text: z.string().min(1).max(200_000) });
export const DocumentActionSchema = z.object({ action: z.enum(["publish", "withdraw", "delete"]) });
const InfoLevel = z.enum(["allow", "ask", "block"]);
export const CapabilityMapSchema = z.object({ expertise: InfoLevel, examples: InfoLevel, requests: z.enum(["ask", "block"]) }).strict();
export const PolicyInputSchema = z.object({ revision: z.number().int(), capabilities: CapabilityMapSchema });
export const SimulateInputSchema = z.object({
  message: z.string().trim().min(1, "Type a message to test.").max(500),
  caller: z.enum(["human", "ai"]).optional(),
  /** Permissions not yet published. Used for this run only. */
  capabilities: CapabilityMapSchema.optional(),
});
export const AuditEventSchema = z.object({
  id: z.string(), at: iso,
  actor: z.enum(["owner", "assistant", "visitor", "system"]),
  channel: ActivityItemSchema.shape.channel,
  operation: z.string(), summary: z.string(),
  decision: z.enum(["allowed", "asked", "approved", "declined", "blocked", "none"]),
  outcome: z.enum(["ok", "pending", "failed"]),
  policyRevision: z.number().int(),
  tool: z.string().nullable(), requestId: z.string().nullable(), factId: z.string().nullable(),
  approver: z.enum(["owner"]).nullable(),
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;
export const AuditFilterSchema = z.object({
  range: z.enum(["24h", "7d", "30d", "all"]).optional(),
  actor: AuditEventSchema.shape.actor.optional(),
  channel: ActivityItemSchema.shape.channel.optional(),
  decision: AuditEventSchema.shape.decision.optional(),
  outcome: AuditEventSchema.shape.outcome.optional(),
  cursor: z.string().max(40).optional(),
});
export type AuditFilter = z.infer<typeof AuditFilterSchema>;
/** Facts written by the web crawler or the owner interview. `ownerSupplied` facts are never overwritten by a crawl. */
export const FactInputSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  text: z.string().trim().min(1).max(1000),
  sourceUrl: z.string().max(500).nullable().optional(),
  ownerSupplied: z.boolean().optional(),
});
export type FactInput = z.infer<typeof FactInputSchema>;
/**
 * replace: crawled facts are swapped for these (owner supplied facts are always kept).
 * merge: upsert by id, add the rest.
 * stage: changed facts wait as a rescan for the owner to review; new facts are staged too.
 */
export const FactsInputSchema = z.object({ mode: z.enum(["replace", "merge", "stage"]), facts: z.array(FactInputSchema).max(200) });
export const FactsResultSchema = z.object({ facts: z.array(FactSchema), staged: z.number().int(), revision: z.number().int() });
export const SeedInputSchema = z.object({
  facts: z.array(FactInputSchema).max(200).default([]),
  pages: PagesInputSchema.shape.pages.default([]),
  profile: z
    .object({
      name: z.string().trim().min(1).max(120).optional(),
      role: z.string().trim().max(160).optional(),
      responseTime: z.string().trim().max(120).optional(),
      services: z.string().trim().max(1000).optional(),
      pricing: z.string().trim().max(1000).optional(),
      declines: z.string().trim().max(1000).optional(),
      formality: z.number().int().min(0).max(2).optional(),
      photoUrl: z.string().max(500).nullable().optional(),
    })
    .optional(),
});
/** `seeded` is false when the agent already had a seed: nothing was changed. */
export const SeedResultSchema = z.object({ seeded: z.boolean(), facts: z.number().int() });
export const ProfileActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rescan") }),
  z.object({ action: z.literal("apply"), ids: z.array(z.string().max(80)).max(200) }),
]);
export const FlagInputSchema = z.object({ flag: z.string().regex(/^[a-zA-Z0-9_]{1,64}$/), enabled: z.boolean() });
/** Error body the owner API returns for every non-2xx answer. */
export const OwnerErrorSchema = z.object({ code: z.string(), message: z.string(), retryable: z.boolean().optional() }).passthrough();
