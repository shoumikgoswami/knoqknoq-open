/**
 * Structured enquiries. Review returns a signed token over the exact fields; submit accepts only those
 * fields, records the consent receipt and files one request however many times it is retried.
 */
import { BRIEF_NOTICE_VERSION, canonicalBrief, sha256Hex, type Brief } from "@knoqknoq/core";
import { hmacB64 } from "./actions";
import { submitRequest, type Ctx, type SubmitOutcome } from "./service";

const REVIEW_TTL = 30 * 60_000;

const digestOf = (threadId: string, b: Brief) => sha256Hex(`${threadId}\n${canonicalBrief(b)}`);
const sign = (ctx: Ctx, digest: string, exp: number) => hmacB64(ctx.ports.secrets.actionSigningKey, `brief.${BRIEF_NOTICE_VERSION}.${digest}.${exp}`);

export async function reviewBrief(ctx: Ctx, threadId: string, brief: Brief) {
  const settings = await ctx.owner.settings();
  const owner = ctx.gate.ownerName;
  const exp = ctx.ports.now() + REVIEW_TTL;
  return {
    reviewToken: `${exp}.${await sign(ctx, await digestOf(threadId, brief), exp)}`,
    expiresAt: new Date(exp).toISOString(),
    recipient: owner,
    purpose: `So ${owner.split(" ")[0]} can review this ${brief.kind} and reply to you. It is not used for marketing.`,
    retention: `Kept for up to ${settings.requestRetentionDays} days. Your chat is not shared.`,
  };
}

export type BriefOutcome = SubmitOutcome & { reference?: string };

export async function submitBrief(ctx: Ctx, threadId: string, brief: Brief, reviewToken: string): Promise<{ ok: true; outcome: BriefOutcome } | { ok: false; code: "REVIEW_AGAIN" | "REVIEW_EXPIRED" }> {
  const [exp, sig] = reviewToken.split(/\.(.*)/s);
  const digest = await digestOf(threadId, brief);
  if (!exp || !sig || sig !== (await sign(ctx, digest, Number(exp)))) return { ok: false, code: "REVIEW_AGAIN" };

  const receiptKey = `receipt:${digest}`;
  const prior = await ctx.owner.section<{ requestId: string; reference: string }>(receiptKey);
  const existing = prior ? await ctx.owner.getRequest(prior.requestId) : undefined;
  // A retry after a lost response answers as before, even if the review has since expired.
  if (prior && existing) return { ok: true, outcome: { requestId: existing.id, status: existing.status === "declined" ? "declined" : "pending", message: `${ctx.gate.ownerName.split(" ")[0]} already has this. Reference ${prior.reference}.`, reference: prior.reference } };
  if (Number(exp) < ctx.ports.now()) return { ok: false, code: "REVIEW_EXPIRED" };

  const reference = ctx.ports.id("rc");
  const outcome = await submitRequest(ctx, threadId,
    { visitor: { name: brief.name, contact: brief.email, company: brief.company }, need: brief.need, budget: brief.budget, timing: brief.timing, proposed_slots: brief.slot ? [brief.slot] : [] },
    "chat",
    { kind: brief.kind, audience: brief.audience, questions: brief.questions, consent: { id: reference, capturedAt: ctx.ports.now(), noticeVersion: BRIEF_NOTICE_VERSION, digest } });
  if (!outcome.requestId) return { ok: true, outcome };
  await ctx.owner.setSection(receiptKey, { requestId: outcome.requestId, reference });
  await ctx.owner.log({ actor: "visitor", action: "brief_shared", channel: "chat", result: "ok", detail: outcome.requestId, at: ctx.ports.now() });
  return { ok: true, outcome: { ...outcome, reference, ...(outcome.status === "pending" ? { message: `Shared with ${ctx.gate.ownerName.split(" ")[0]}. Reference ${reference}. This is waiting for review. It is not a quote or a booking.` } : {}) } };
}
