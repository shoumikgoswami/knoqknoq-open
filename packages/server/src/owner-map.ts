import { readBack, type Policy, type ProfileFact } from "@knoqknoq/core";
import type { ActivityItem, AuditEvent, Fact, RequestItem, Rule } from "@knoqknoq/owner-contract";
import type { ActivityEntry, AuditEntry, Contact, RequestRecord } from "./ports";

/** Pure mappers from what the edge stores to what owner-contract says the dashboard receives. */

export const toIso = (ms: number): string => new Date(ms).toISOString();

export const validTimeZone = (tz: string): boolean => {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
};

// ---- rules ----
export const toRule = (r: { id: string; policy: Policy; active: boolean }): Rule => {
  const unenforceable = r.policy.kind === "unenforceable";
  return {
    id: r.id, sentence: r.policy.sentence, kind: r.policy.kind, readBack: readBack(r.policy),
    status: unenforceable ? "needs_review" : "active", reason: r.policy.unenforceable_reason, active: r.active && !unenforceable,
  };
};

// ---- facts ----
/** Facts that mirror the profile text fields (services, pricing, declines). Hidden from the facts list. */
export const PROFILE_FACT_PREFIX = "pf:";
export const isProfileFact = (f: { id: string }) => f.id.startsWith(PROFILE_FACT_PREFIX);
export const toFact = (f: ProfileFact): Fact => ({ id: f.id, text: f.fact, sourceUrl: f.sourceUrl ?? null, ownerSupplied: !!f.ownerSupplied });

// ---- requests ----
const SOURCE_LABEL: Record<string, string> = { chat: "Chat on your page", mcp: "Assistant over MCP", a2a: "Assistant over A2A", rest: "REST caller" };
export const contactSourceLabel = (c?: Contact): string | undefined => (c ? SOURCE_LABEL[c.firstChannel] ?? c.firstChannel : undefined);

export function toRequestItem(rec: RequestRecord, contact: Contact | undefined, flags: { takeover: boolean; deleted: boolean }, timeZone: string): RequestItem {
  const start = rec.acceptedSlot ?? rec.proposedSlots[0];
  return {
    id: rec.id,
    status: rec.status,
    visitor: { name: contact?.name ?? "Visitor", ...(contact?.company ? { company: contact.company } : {}), ...(contact?.email ? { contact: contact.email } : {}) },
    need: rec.need,
    ...(rec.budget ? { budget: rec.budget } : {}),
    ...(rec.timing ? { timing: rec.timing } : {}),
    ...(start ? { slot: { startIso: start, timeZone, durationMinutes: rec.lengthMin } } : {}),
    ...(rec.ruleApplied ? { ruleApplied: rec.ruleApplied } : {}),
    source: rec.source,
    updatedAt: toIso(rec.decidedAt ?? rec.createdAt),
    revision: rec.revision,
    takeover: flags.takeover,
    deleted: flags.deleted,
    ...(rec.kind ? { kind: rec.kind } : {}),
    ...(rec.audience ? { audience: `${rec.audience.count.toLocaleString("en-US")} ${rec.audience.unit}` } : {}),
    ...(rec.questions?.length ? { questions: rec.questions } : {}),
    ...(rec.consent ? { consent: { reference: rec.consent.id, capturedAt: toIso(rec.consent.capturedAt), noticeVersion: rec.consent.noticeVersion } } : {}),
    ...(rec.decidedBy ? { decision: { by: rec.decidedBy, at: toIso(rec.decidedAt ?? rec.createdAt), delivery: rec.delivery?.status ?? ("not_recorded" as const) } } : {}),
  };
}

// ---- activity ----
const CHANNELS = new Set(["chat", "mcp", "a2a", "rest", "telegram", "email", "dashboard"]);
const SUMMARY: Record<string, string> = {
  request_filed: "A request was filed for your review",
  declined_by_rule: "A request was declined politely by one of your rules",
  approve: "A request was approved", decline: "A request was declined", suggest: "Another time was suggested",
  takeover: "You stepped in on a conversation", handback: "You handed a conversation back to the assistant", owner_reply: "You replied to a visitor",
  answered: "The assistant answered a question", tool_rejected: "The assistant refused a request that broke a limit",
  provider_error: "The assistant could not answer", notify_failed: "We could not reach you about a new request",
  device_paired: "A Hermes device was paired", device_revoked: "A Hermes device was revoked",
  rule_saved: "A rule was saved", rule_removed: "A rule was removed", profile_saved: "Your profile was saved", facts_updated: "Profile facts were updated",
  rescan_applied: "Rescan changes were applied", fact_published: "A fact was published", fact_withdrawn: "A fact was withdrawn", policy_published: "Permissions were changed", seeded: "The first profile was created from your site", flag_set: "A preview option was changed",
  activity_cleared: "The activity log was cleared", brief_shared: "A visitor shared an enquiry", delivery_retried: "You sent a decision email again", knowledge_reviewed: "You checked your public facts", daily_limit_reached: "The daily answer limit was reached", request_blocked: "A request was refused because requests are turned off", audit_exported: "The audit record was exported", hermes_selection_changed: "The Hermes profile or model was changed",
};

const outcomeFor = (e: ActivityEntry): ActivityItem["outcome"] => {
  switch (e.action) {
    case "request_filed": return "pending";
    case "declined_by_rule": case "decline": return "declined";
    case "approve": return "approved";
    case "suggest": return "rescheduled";
    case "tool_rejected": case "provider_error": case "notify_failed": return "failed";
    default: return e.result === "failed" || e.result === "error" ? "failed" : "answered";
  }
};

const DECISION: Record<string, AuditEvent["decision"]> = {
  answered: "allowed", request_filed: "asked", approve: "approved", decline: "declined", declined_by_rule: "declined",
  brief_shared: "asked", request_blocked: "blocked", tool_rejected: "blocked", daily_limit_reached: "blocked",
};
const ACTORS = new Set(["owner", "assistant", "visitor", "system"]);

/** Ids are passed through only when they have an id's shape, so no free text reaches the ledger view. */
export function toAuditEvent(e: AuditEntry): AuditEvent {
  const item = toActivityItem(e);
  const ref = e.detail && /^[A-Za-z0-9_:-]{1,60}$/.test(e.detail) ? e.detail : null;
  const aboutFact = e.action.startsWith("fact_");
  return {
    id: e.id, at: item.at, channel: item.channel, summary: item.summary, operation: e.action,
    actor: (ACTORS.has(e.actor) ? e.actor : "system") as AuditEvent["actor"],
    decision: DECISION[e.action] ?? "none",
    outcome: item.outcome === "failed" ? "failed" : e.action === "request_filed" ? "pending" : "ok",
    policyRevision: e.policyRevision, tool: e.tool ?? null,
    requestId: ref?.startsWith("r_") ? ref : null,
    factId: aboutFact ? ref : null,
    approver: e.action === "approve" || e.action === "decline" ? "owner" : null,
  };
}

export function toActivityItem(e: ActivityEntry): ActivityItem {
  const summary = e.action.startsWith("settings_") ? `Settings changed: ${e.action.slice(9)}` : SUMMARY[e.action] ?? e.action.replace(/_/g, " ");
  return {
    id: e.id,
    at: toIso(e.at),
    channel: CHANNELS.has(e.channel) ? (e.channel as ActivityItem["channel"]) : "dashboard", // "owner" and "system" show as the dashboard
    outcome: outcomeFor(e),
    summary,
    ...(e.rule ? { rule: e.rule } : {}),
    ...(e.detail && /^r_/.test(e.detail) ? { requestId: e.detail } : {}),
  };
}
